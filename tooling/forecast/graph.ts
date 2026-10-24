// The graph the milestone forecast schedules (DZ-83), parsed from docs/product/programme.md — §5's
// ledger rows, §2's lane order, §4's milestones — and from each brief's `## Sessions` list. Strict:
// text it cannot read is an Error naming the block or the table cell and the text. Pure: it takes
// the documents as strings.
//   bun tooling/forecast.ts --graph      prints the parsed graph as JSON
//   bun test tooling/forecast/graph.test.ts

import { isCalendarDate } from "./calendar";

export const LANES = ["A", "B", "C", "spine"] as const;
export type Lane = (typeof LANES)[number];
export const QUEUES = ["ops", "A", "B", "C"] as const;
export type Queue = (typeof QUEUES)[number];

/**
 * One session. `deps` holds what must have merged before it starts: a session id (`B03/S3`) or a
 * block id (`B02`), which stands for every scheduled session of that block.
 */
export type Session = {
  id: string;
  block: string;
  name: string;
  wave: number;
  lane: Lane;
  deps: string[];
};
/** A concurrency step: `cap` sessions at once, `ops` of them on the ops queue, until `until` has merged. */
export type Step = { cap: number; ops: number; until: string[] };
export type Milestone = { id: string; commitment: string; members: string[] };
export type Ticket = { code: string; gates: string[] };
/**
 * `sessions` is in ledger order and, inside a block, in run order. `members`, `gates`, `until` and
 * `after` name sessions the way `deps` does. `outside` lists the blocks the forecast does not schedule.
 */
export type Graph = {
  sessions: Session[];
  queues: Record<Queue, string[]>;
  steps: Step[];
  pull: { sessions: string[]; after: string[] };
  milestones: Milestone[];
  tickets: Ticket[];
  outside: string[];
};

/** What the forecast takes from the plan as constants: `RULES`. */
export type Rules = {
  /** A block whose run order is not its brief's listing order. */
  runOrder: Readonly<Record<string, readonly string[]>>;
  /** The concurrency steps, in order; the last one's `until` is empty. */
  steps: readonly Step[];
  /** Spine blocks that open a lane's queue instead of running on `ops`. */
  spineOnLane: Readonly<Record<string, Queue>>;
  /** Lane sessions the `ops` queue may also run once `after` has merged. */
  pull: { sessions: readonly string[]; after: readonly string[] };
  /** The members of a milestone whose wave exit is `mid-W<n>`. */
  midWave: Readonly<Record<string, readonly string[]>>;
  /** Sessions a milestone does not wait for. */
  excludes: Readonly<Record<string, readonly string[]>>;
};

export const RULES: Rules = {
  runOrder: {
    // Source: programme.md §2 ("B04/S5, the first B04 Session", then "B04/S5b, S1, S2, S2b, S3, S4 and S6 run in that order"), DZ-89.
    B04: ["S5", "S5b", "S1", "S2", "S2b", "S3", "S4", "S6"],
    // Source: blocks/B16.md, Sessions ("S1–S7, then S8b before S8 …, then S9–S11").
    B16: ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8b", "S8", "S9", "S10", "S11", "S12"],
    // Source: blocks/B32.md, Sessions ("Order: S1b … runs first, then S1 …, then S5 and S10's
    // fallback rehearsal"), and programme.md §2, W5 lane B ("B32 (S1b first)").
    B32: ["S1b", "S1", "S5", "S10", "S2", "S3", "S4", "S6", "S7", "S8", "S9"],
  },
  // Source: programme.md §1 ("W0's concurrency steps (1 until B02 merges, 2 until B04/S5, 3 after)")
  // and §2 ("At most two run at once"; after B04/S5, one session each on `a`, `b` and `ops`).
  steps: [
    { cap: 1, ops: 1, until: ["B02"] },
    { cap: 2, ops: 2, until: ["B04/S5"] },
    { cap: 3, ops: 1, until: [] },
  ],
  // Source: programme.md §2 ("B05 on `a`, B06 on `b`").
  spineOnLane: { B05: "A", B06: "B" },
  // Source: programme.md §2 ("Once B03 and B04 have both merged … B10/S1, then B07/S1–S3"), DZ-83.
  pull: { sessions: ["B10/S1", "B07/S1", "B07/S2", "B07/S3"], after: ["B03", "B04"] },
  // Source: programme.md §4, M3's Proof cell ("B20, B21 merged").
  midWave: { M3: ["B20", "B21"] },
  // Source: programme.md §2, W3 lane C ("B24 (S10 after M4 if late)"), DZ-83.
  excludes: { M4: ["B24/S10"] },
};

const BLOCK = String.raw`B\d{2}[a-z]?`;
const NAME = String.raw`S\d+[a-z]?`;
const SPAN = `${NAME}(?:–${NAME})?`;
const LIST = `${SPAN}(?:(?:, | and )${SPAN})*`;
const PLACE = String.raw`(?:W\d|post-M6)·(?:A|B|C|spine)`;
const ANY_FREE_LANE = "any free lane";
const POST_M6 = "post-M6";

export type Span = { from: string; to: string };
export type Placement = { wave: number | typeof POST_M6; lane: Lane };
export type Status = "not started" | "in progress" | "merged";
export type LedgerRow = {
  block: string;
  placement: Placement;
  moves: { spans: Span[]; to: Placement | typeof ANY_FREE_LANE }[];
  estimate: number;
  dependsOn: string;
  status: Status;
};
/** One reference of a *Depends on* cell and the sessions of the row's own block it gates. */
export type Edge = {
  kind: "block" | "session" | "ticket" | "decision";
  on: string;
  gates: string[];
  qualified: boolean;
};

function isLane(value: string): value is Lane {
  return LANES.some((lane) => lane === value);
}

// ── markdown ────────────────────────────────────────────────────────────────────────────────────

/** The lines under the one heading `heading` matches, up to the next heading of its level or above. */
function section(text: string, heading: RegExp, where: string): string[] {
  const lines = text.split("\n");
  const starts = lines.flatMap((line, index) => (heading.test(line) ? [index] : []));
  const [start] = starts;
  if (start === undefined || starts.length !== 1) {
    throw new Error(`${where}: expected one heading matching ${heading}, found ${starts.length}`);
  }
  const level = /^#+/.exec(lines[start] ?? "")?.[0].length ?? 0;
  const below = lines.slice(start + 1);
  const end = below.findIndex((line) => {
    const hashes = /^(#+) /.exec(line)?.[1];
    return hashes !== undefined && hashes.length <= level;
  });
  return end === -1 ? below : below.slice(0, end);
}

function rowCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|") || trimmed.length < 2) return null;
  return trimmed
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

type Table = { header: string[]; rows: { cells: string[]; text: string }[] };

/** Whether `line` is the `|---|---|` line that follows a table's header. */
function isRule(line: string): boolean {
  return rowCells(line)?.every((cell) => /^:?-+:?$/.test(cell)) === true;
}

/**
 * The first table under `lines` whose header row holds every name in `columns`. It ends at the
 * first blank line. A line between its `|---|` line and that blank line which is not a row of the
 * header's width is an error, and so are rows further down the section that no header of their own
 * opens: nothing would read them.
 */
function findTable(lines: string[], columns: readonly string[], where: string): Table {
  const at = lines.findIndex((line) => {
    const header = rowCells(line);
    return header !== null && columns.every((column) => header.includes(column));
  });
  const header = at === -1 ? null : rowCells(lines[at] ?? "");
  if (header === null)
    throw new Error(`${where}: no table with the columns ${columns.join(" | ")}`);
  if (!isRule(lines[at + 1] ?? "")) {
    throw new Error(`${where}: the table's header is not followed by a |---| line`);
  }
  const rows: Table["rows"] = [];
  let end = at + 2;
  for (; end < lines.length; end += 1) {
    const line = lines[end] ?? "";
    if (line.trim() === "") break;
    const cells = rowCells(line);
    if (cells === null) throw new Error(`${where}: a line inside the table is not a row: ${line}`);
    if (cells.length !== header.length) {
      throw new Error(
        `${where}: a row has ${cells.length} cells and the header has ${header.length}: ${line}`,
      );
    }
    rows.push({ cells, text: line });
  }
  const piped = (index: number) => (lines[index] ?? "").trim().startsWith("|");
  for (let index = end; index < lines.length; index += 1) {
    if (!piped(index)) continue;
    if (!isRule(lines[index + 1] ?? "")) {
      throw new Error(
        `${where}: a row below the table's end belongs to no table: ${lines[index] ?? ""}`,
      );
    }
    while (piped(index + 1)) index += 1;
  }
  return { header, rows };
}

function cell(table: Table, row: { cells: string[] }, column: string, where: string): string {
  const value = row.cells[table.header.indexOf(column)];
  if (value === undefined) throw new Error(`${where}: no column ${column}`);
  return value;
}

// ── session lists ───────────────────────────────────────────────────────────────────────────────

/** `S4 and S6`, `S12, S15 and S16`, `S8–S14`; null when the text is anything else. */
export function parseSpans(text: string): Span[] | null {
  if (!new RegExp(`^${LIST}$`).test(text)) return null;
  return text.split(/, | and /).map((span) => {
    const [from = span, to = from] = span.split("–");
    return { from, to };
  });
}

/** The sessions the spans name, a range read over `listed` — the block's sessions in brief order. */
function resolveSpans(spans: Span[], block: string, listed: string[], where: string): string[] {
  const names: string[] = [];
  for (const { from, to } of spans) {
    const first = listed.indexOf(from);
    const last = listed.indexOf(to);
    const text = from === to ? from : `${from}–${to}`;
    if (first === -1) throw new Error(`${where}: ${from} is not a session of ${block}`);
    if (last === -1) throw new Error(`${where}: ${to} is not a session of ${block}`);
    if (last < first) throw new Error(`${where}: the range ${text} runs backwards in ${block}`);
    for (const name of listed.slice(first, last + 1)) {
      if (names.includes(name)) throw new Error(`${where}: ${name} is named twice`);
      names.push(name);
    }
  }
  return names;
}

// ── §5 ──────────────────────────────────────────────────────────────────────────────────────────

function parsePlacement(text: string): Placement {
  const [wave = "", lane = ""] = text.split("·");
  if (!isLane(lane)) throw new Error(`"${text}" is not a wave and a lane`);
  return { wave: wave === POST_M6 ? POST_M6 : Number(wave.slice(1)), lane };
}

function parseWaveLane(block: string, text: string): Pick<LedgerRow, "placement" | "moves"> {
  const where = `§5 ${block} Wave·lane`;
  const [first = "", ...rest] = text.split(";").map((clause) => clause.trim());
  if (!new RegExp(`^${PLACE}$`).test(first)) {
    throw new Error(`${where}: "${first}" is not a wave and a lane`);
  }
  const moves: LedgerRow["moves"] = rest.map((clause) => {
    const match = new RegExp(`^(${LIST}) (${PLACE}|${ANY_FREE_LANE})$`).exec(clause);
    const spans = match === null ? null : parseSpans(match[1] ?? "");
    const to = match?.[2];
    if (spans === null || to === undefined) {
      throw new Error(`${where}: "${clause}" is not sessions followed by a wave and a lane`);
    }
    return { spans, to: to === ANY_FREE_LANE ? ANY_FREE_LANE : parsePlacement(to) };
  });
  return { placement: parsePlacement(first), moves };
}

function parseStatus(block: string, text: string): Status {
  const match =
    /^(not started|in progress \(S\d+[a-z]?\)|merged)(?: — \[#\d+\]\(https:\/\/\S+\))?$/.exec(text);
  const word = match?.[1];
  if (word === undefined) throw new Error(`§5 ${block} Status: "${text}" is not a status`);
  if (word === "not started" || word === "merged") return word;
  return "in progress";
}

export function parseLedger(programme: string): LedgerRow[] {
  const where = "programme.md §5";
  const columns = ["Block", "Wave·lane", "Estimate (sessions)", "Depends on", "Status"];
  const table = findTable(section(programme, /^## 5\. Block ledger$/, where), columns, where);
  const rows = table.rows.map((row) => {
    const link = cell(table, row, "Block", where);
    const block = new RegExp(String.raw`^\[(${BLOCK})\]\(\./blocks/(${BLOCK})\.md\)$`).exec(link);
    const id = block?.[1];
    if (id === undefined || block?.[2] !== id) {
      throw new Error(`${where}: "${link}" is not a block linked to its brief`);
    }
    const estimate = /^≤?(\d+)$/.exec(cell(table, row, "Estimate (sessions)", where))?.[1];
    if (estimate === undefined) {
      throw new Error(
        `§5 ${id} Estimate: "${cell(table, row, "Estimate (sessions)", where)}" is not a number of sessions`,
      );
    }
    return {
      block: id,
      ...parseWaveLane(id, cell(table, row, "Wave·lane", where)),
      estimate: Number(estimate),
      dependsOn: cell(table, row, "Depends on", where),
      status: parseStatus(id, cell(table, row, "Status", where)),
    };
  });
  if (rows.length === 0) throw new Error(`${where}: the ledger has no row`);
  for (const [index, row] of rows.entries()) {
    if (rows.findIndex((other) => other.block === row.block) !== index) {
      throw new Error(`${where}: ${row.block} has two rows`);
    }
  }
  return rows;
}

/**
 * The references of one *Depends on* cell, for the block whose sessions are `listed`. Clauses are
 * split on `;`. A `before S…` or `for S…` qualifier narrows its own reference and the unqualified
 * ones before it in the clause, back to the previous qualified reference; `B13/B16` is both blocks.
 */
export function parseDependsOn(block: string, text: string, listed: string[]): Edge[] {
  const where = `§5 ${block} Depends on`;
  const reference = String.raw`(${BLOCK}/${NAME})|(${BLOCK}(?:/${BLOCK})+)|(${BLOCK})|([TRGP]\d+)|(DZ-\d+)`;
  const item = new RegExp(`(?:${reference})(?: (?:before|for) (${LIST}))?(?=, |$)`, "y");
  const edges: Edge[] = [];
  if (text === "—") return edges;
  for (const clause of text.split(";").map((part) => part.trim())) {
    let open = edges.length;
    let at = 0;
    while (at < clause.length || clause === "") {
      item.lastIndex = at;
      const match = item.exec(clause);
      if (match === null) {
        throw new Error(`${where}: cannot read "${clause.slice(at)}" in "${text}"`);
      }
      const [, session, blocks, whole, ticket, decision, qualifier] = match;
      const found: Pick<Edge, "kind" | "on">[] = [];
      if (session !== undefined) found.push({ kind: "session", on: session });
      for (const on of blocks?.split("/") ?? []) found.push({ kind: "block", on });
      if (whole !== undefined) found.push({ kind: "block", on: whole });
      if (ticket !== undefined) found.push({ kind: "ticket", on: ticket });
      if (decision !== undefined) found.push({ kind: "decision", on: decision });
      for (const one of found) edges.push({ ...one, gates: [...listed], qualified: false });
      const spans = qualifier === undefined ? null : parseSpans(qualifier);
      if (spans !== null) {
        const gates = resolveSpans(spans, block, listed, where);
        for (const edge of edges.slice(open)) {
          edge.gates = [...gates];
          edge.qualified = true;
        }
        open = edges.length;
      }
      at = item.lastIndex + 2;
    }
  }
  return edges;
}

// ── briefs ──────────────────────────────────────────────────────────────────────────────────────

function expandBriefSpan(block: string, from: string, to: string | undefined): string[] {
  if (to === undefined) return [from];
  const first = /^S(\d+)$/.exec(from)?.[1];
  const last = /^S(\d+)$/.exec(to)?.[1];
  if (first === undefined || last === undefined || Number(last) <= Number(first)) {
    throw new Error(`${block}.md Sessions: "${from}–${to}" is not a range of numbered sessions`);
  }
  const names: string[] = [];
  for (let n = Number(first); n <= Number(last); n += 1) names.push(`S${n}`);
  return names;
}

/**
 * The session names of a brief, in the order its `## Sessions` section lists them: its `### S<id>`
 * headings where it has any, otherwise its top-level list items (`- **S1** …`, `- S1 — …`). A
 * range (`S3–S6`) is every session in it, and one item may open several (`S8–S9 — …; S10–S11 — …`).
 */
export function parseBriefSessions(block: string, brief: string): string[] {
  const where = `${block}.md Sessions`;
  const lines = section(brief, /^## Sessions$/, where);
  const names: string[] = [];
  const add = (from: string | undefined, to: string | undefined, text: string) => {
    if (from === undefined) throw new Error(`${where}: "${text}" names no session`);
    for (const name of expandBriefSpan(block, from, to)) {
      if (names.includes(name)) throw new Error(`${where}: ${name} is listed twice`);
      names.push(name);
    }
  };
  const headings = lines.filter((line) => line.startsWith("### "));
  const heading = new RegExp(`^### (${NAME})(?:–(${NAME}))? — `);
  const bold = new RegExp(String.raw`^- \*\*(${NAME})(?:–(${NAME}))?\*\*(?: |$)`);
  const dashed = new RegExp(`(?:^- |; )(${NAME})(?:–(${NAME}))? — `, "g");
  for (const line of headings) {
    const match = heading.exec(line);
    add(match?.[1], match?.[2], line);
  }
  if (headings.length > 0) return names;
  for (const line of lines.filter((candidate) => candidate.startsWith("- "))) {
    const match = bold.exec(line);
    if (match !== null) {
      add(match[1], match[2], line);
      continue;
    }
    const opened = [...line.matchAll(dashed)];
    if (opened[0]?.index !== 0) add(undefined, undefined, line);
    for (const one of opened) add(one[1], one[2], line);
  }
  if (names.length === 0) throw new Error(`${where}: the section lists no session`);
  return names;
}

// ── §2 ──────────────────────────────────────────────────────────────────────────────────────────

export type LaneItem = { block: string; spans: Span[] | null };

/**
 * One lane cell of §2's waves table: items joined by `→`, each a block (`B07`), a block with a
 * session list (`B09/S1–S6`, `B16 (S1–S11)`) or a block with a note in parentheses, which is
 * dropped; `—` is an empty cell.
 */
export function parseLaneCell(where: string, text: string): LaneItem[] {
  if (text === "—") return [];
  return text.split("→").map((part) => {
    const item = part.trim();
    const slashed = new RegExp(`^(${BLOCK})/(${LIST})$`).exec(item);
    const bracketed = new RegExp(String.raw`^(${BLOCK})(?: \(([^()]+)\))?$`).exec(item);
    const block = slashed?.[1] ?? bracketed?.[1];
    if (block === undefined) throw new Error(`${where}: cannot read the item "${item}"`);
    const list = slashed?.[2] ?? bracketed?.[2];
    return { block, spans: list === undefined ? null : parseSpans(list) };
  });
}

// ── the graph ───────────────────────────────────────────────────────────────────────────────────

type Block = {
  row: LedgerRow;
  listed: string[];
  run: string[];
  place: Map<string, Placement>;
  scheduled: boolean;
};

function readBlock(row: LedgerRow, brief: string | undefined, rules: Rules): Block {
  if (brief === undefined) throw new Error(`${row.block}: no brief was given for the block`);
  const listed = parseBriefSessions(row.block, brief);
  if (listed.length !== row.estimate) {
    throw new Error(
      `${row.block}: the brief lists ${listed.length} sessions (${listed.join(", ")}) and §5's estimate is ${row.estimate}`,
    );
  }
  const order = rules.runOrder[row.block];
  if (order !== undefined && [...order].sort().join() !== [...listed].sort().join()) {
    throw new Error(
      `${row.block}: its run order (${order.join(", ")}) does not name the brief's sessions (${listed.join(", ")})`,
    );
  }
  const scheduled = row.placement.wave !== POST_M6;
  const place = new Map(listed.map((name) => [name, row.placement]));
  for (const move of row.moves) {
    const where = `§5 ${row.block} Wave·lane`;
    for (const name of resolveSpans(move.spans, row.block, listed, where)) {
      if (move.to === ANY_FREE_LANE) {
        if (scheduled) throw new Error(`${where}: ${name} is given no wave ("${ANY_FREE_LANE}")`);
      } else if (scheduled && move.to.wave === POST_M6) {
        throw new Error(`${where}: ${name} is moved outside the forecast`);
      } else {
        place.set(name, move.to);
      }
    }
  }
  return { row, listed, run: order === undefined ? listed : [...order], place, scheduled };
}

function compress(ids: Iterable<string>, sessions: Session[]): string[] {
  const wanted = new Set(ids);
  const out: string[] = [];
  const blocks = [...new Set(sessions.map((session) => session.block))];
  for (const block of blocks) {
    const own = sessions.filter((session) => session.block === block).map((session) => session.id);
    const hit = own.filter((id) => wanted.has(id));
    if (hit.length === own.length) out.push(block);
    else out.push(...hit);
  }
  return out;
}

/** The session ids a reference stands for: itself, or every session of the block it names. */
export function expand(reference: string, sessions: readonly Session[]): string[] {
  if (reference.includes("/")) return [reference];
  return sessions.filter((session) => session.block === reference).map((session) => session.id);
}

function findCycle(sessions: Session[]): string[] | null {
  const deps = new Map(
    sessions.map((session) => [session.id, session.deps.flatMap((dep) => expand(dep, sessions))]),
  );
  const state = new Map<string, "open" | "done">();
  for (const root of sessions) {
    if (state.has(root.id)) continue;
    const path: { id: string; next: number }[] = [{ id: root.id, next: 0 }];
    state.set(root.id, "open");
    for (let top = path.at(-1); top !== undefined; top = path.at(-1)) {
      const dep = deps.get(top.id)?.[top.next];
      top.next += 1;
      if (dep === undefined) {
        state.set(top.id, "done");
        path.pop();
      } else if (state.get(dep) === "open") {
        return [
          ...path.slice(path.findIndex((step) => step.id === dep)).map((step) => step.id),
          dep,
        ];
      } else if (!state.has(dep)) {
        state.set(dep, "open");
        path.push({ id: dep, next: 0 });
      }
    }
  }
  return null;
}

export type MilestoneRow = { id: string; exit: string; commitment: string; proof: string };

export function parseMilestones(programme: string): MilestoneRow[] {
  const where = "programme.md §4";
  const columns = ["Milestone", "Wave exit", "Date", "Proof"];
  const table = findTable(section(programme, /^## 4\. Milestones$/, where), columns, where);
  const rows = table.rows.map((row) => {
    const name = cell(table, row, "Milestone", where);
    const id = /^\*\*(M\d+) — /.exec(name)?.[1];
    if (id === undefined) throw new Error(`${where}: "${name}" does not name a milestone`);
    const date = cell(table, row, "Date", where);
    const commitment = /\d{4}-\d{2}-\d{2}/.exec(date)?.[0];
    if (commitment === undefined) throw new Error(`§4 ${id} Date: "${date}" holds no date`);
    if (!isCalendarDate(commitment)) {
      throw new Error(`§4 ${id} Date: "${commitment}" is not a calendar date`);
    }
    return {
      id,
      exit: cell(table, row, "Wave exit", where),
      commitment,
      proof: cell(table, row, "Proof", where),
    };
  });
  for (const [index, row] of rows.entries()) {
    if (rows.findIndex((other) => other.id === row.id) !== index) {
      throw new Error(`${where}: ${row.id} has two rows`);
    }
  }
  return rows;
}

/** The ids of §5's blocks, in ledger order: the briefs `parseGraph` needs. */
export function ledgerBlocks(programme: string): string[] {
  return parseLedger(programme).map((row) => row.block);
}

export function parseGraph(
  programme: string,
  briefs: ReadonlyMap<string, string>,
  rules: Rules = RULES,
): Graph {
  const blocks = new Map(
    parseLedger(programme).map((row) => [row.block, readBlock(row, briefs.get(row.block), rules)]),
  );
  const outside = [...blocks.values()]
    .filter((block) => !block.scheduled)
    .map((block) => block.row.block);

  // §2's waves table: its rows are the waves a session or a milestone may name.
  const whereWaves = "programme.md §2";
  const lanes = ["A", "B", "C"] as const;
  const waves = findTable(
    section(programme, /^## 2\. Waves × lanes$/, whereWaves),
    ["Wave", ...lanes.map((lane) => `Lane ${lane}`)],
    whereWaves,
  );
  const waveRows = waves.rows.map((row) => {
    const label = cell(waves, row, "Wave", whereWaves);
    const wave = /^\*\*W(\d) /.exec(label)?.[1];
    if (wave === undefined) throw new Error(`${whereWaves}: "${label}" does not name a wave`);
    return { wave: Number(wave), row };
  });
  const knownWave = (wave: number, where: string): number => {
    if (!waveRows.some((one) => one.wave === wave)) {
      throw new Error(
        `${where}: W${wave} is not a wave of §2's table (${waveRows.map((one) => `W${one.wave}`).join(", ")})`,
      );
    }
    return wave;
  };

  // Sessions, with the wave and lane §5 gives each.
  const sessions: Session[] = [];
  for (const block of blocks.values()) {
    if (!block.scheduled) continue;
    for (const name of block.run) {
      const placement = block.place.get(name);
      if (placement === undefined || placement.wave === POST_M6) {
        throw new Error(`${block.row.block}/${name}: §5 gives it no wave`);
      }
      const id = `${block.row.block}/${name}`;
      sessions.push({
        id,
        block: block.row.block,
        name,
        wave: knownWave(placement.wave, `§5 ${block.row.block} Wave·lane`),
        lane: placement.lane,
        deps: [],
      });
    }
  }
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const session = (id: string, where: string): Session => {
    const found = byId.get(id);
    if (found === undefined) throw new Error(`${where}: ${id} is not a scheduled session`);
    return found;
  };

  // §5 Depends on, and the order inside a block.
  const tickets = new Map<string, Set<string>>();
  for (const block of blocks.values()) {
    const id = block.row.block;
    const where = `§5 ${id} Depends on`;
    const predecessors = new Map<string, string[]>();
    const others = new Map<string, string[]>();
    for (const edge of parseDependsOn(id, block.row.dependsOn, block.listed)) {
      if (edge.kind === "decision") continue;
      if (edge.kind === "ticket") {
        const gated = tickets.get(edge.on) ?? new Set<string>();
        tickets.set(edge.on, gated);
        if (block.scheduled) for (const name of edge.gates) gated.add(`${id}/${name}`);
        continue;
      }
      const [target = edge.on, targetName] = edge.on.split("/");
      const other = blocks.get(target);
      if (other === undefined) throw new Error(`${where}: ${target} is not a block of the ledger`);
      if (targetName !== undefined && !other.listed.includes(targetName)) {
        throw new Error(`${where}: ${edge.on} is not a session of ${target}`);
      }
      if (!block.scheduled) continue;
      if (!other.scheduled)
        throw new Error(`${where}: ${edge.on} is outside the forecast (${POST_M6})`);
      if (target === id && targetName === undefined) {
        throw new Error(`${where}: ${id} cannot wait for itself`);
      }
      if (target === id && !edge.qualified) {
        throw new Error(`${where}: ${edge.on} cannot gate every session of its own block`);
      }
      for (const name of edge.gates) {
        if (target === id && name === targetName) {
          throw new Error(`${where}: ${edge.on} cannot wait for itself`);
        }
        const into = target === id ? predecessors : others;
        into.set(name, [...(into.get(name) ?? []), edge.on]);
      }
    }
    if (!block.scheduled) continue;
    for (const [index, name] of block.run.entries()) {
      const own = session(`${id}/${name}`, where);
      // A session waits for the nearest earlier session of its block whose wave is not later than its own.
      const earlier = block.run
        .slice(0, index)
        .reverse()
        .find((before) => session(`${id}/${before}`, where).wave <= own.wave);
      const implicit = earlier === undefined ? [] : [`${id}/${earlier}`];
      own.deps = [
        ...new Set([...(predecessors.get(name) ?? implicit), ...(others.get(name) ?? [])]),
      ];
    }
  }
  const cycle = findCycle(sessions);
  if (cycle !== null) {
    throw new Error(`dependency cycle, each waiting for the next: ${cycle.join(" → ")}`);
  }

  // §2 lane order.
  const queues: Record<Queue, string[]> = { ops: [], A: [], B: [], C: [] };
  const rowOf = new Map<string, { wave: number; where: string }>();
  for (const { wave, row } of waveRows) {
    if (wave === 0) continue;
    for (const lane of lanes) {
      const where = `§2 W${wave} Lane ${lane}`;
      const items = parseLaneCell(where, cell(waves, row, `Lane ${lane}`, whereWaves));
      const listed = items.map((item) => {
        const block = blocks.get(item.block);
        if (block === undefined || !block.scheduled) {
          throw new Error(`${where}: ${item.block} is not a scheduled block`);
        }
        if (item.spans === null) return null;
        const names = resolveSpans(item.spans, item.block, block.listed, where);
        return block.run
          .filter((name) => names.includes(name))
          .map((name) => `${item.block}/${name}`);
      });
      const named = new Set(listed.flatMap((ids) => ids ?? []));
      for (const [index, item] of items.entries()) {
        const ids =
          listed[index] ??
          sessions
            .filter(
              (one) =>
                one.block === item.block &&
                one.wave === wave &&
                one.lane === lane &&
                !named.has(one.id),
            )
            .map((one) => one.id);
        if (ids.length === 0) {
          throw new Error(
            `${where}: ${item.block} has no session in W${wave} on lane ${lane} that the cell does not name elsewhere`,
          );
        }
        queues[lane].push(...ids);
        for (const id of ids) rowOf.set(id, { wave, where });
      }
    }
  }
  for (const one of sessions) {
    if (one.lane === "spine") continue;
    const found = lanes.filter((lane) => queues[lane].includes(one.id));
    const times = lanes.reduce(
      (count, lane) => count + queues[lane].filter((id) => id === one.id).length,
      0,
    );
    if (times !== 1 || found[0] !== one.lane) {
      throw new Error(
        `${one.id}: §5 places it on lane ${one.lane} and §2 lists it ${times} time(s) (${found.map((lane) => `lane ${lane}`).join(", ") || "on no lane"})`,
      );
    }
  }
  for (const lane of lanes) {
    for (const id of queues[lane]) {
      const one = session(id, `§2 Lane ${lane}`);
      if (one.lane !== lane) {
        throw new Error(`${id}: §5 places it on ${one.lane} and §2 lists it on lane ${lane}`);
      }
    }
  }
  for (const [id, listed] of rowOf) {
    const one = session(id, listed.where);
    if (one.wave !== listed.wave) {
      throw new Error(
        `${listed.where}: ${id} is listed in W${listed.wave} and §5 runs it in W${one.wave}`,
      );
    }
  }

  // Spine sessions run on `ops`, or open the lane the rules name; the pull follows its gate on `ops`.
  const head: Record<Queue, string[]> = { ops: [], A: [], B: [], C: [] };
  for (const one of sessions) {
    if (one.lane === "spine") head[rules.spineOnLane[one.block] ?? "ops"].push(one.id);
  }
  const gate = new Set(rules.pull.after.flatMap((reference) => expand(reference, sessions)));
  const last = head.ops.map((id) => gate.has(id)).lastIndexOf(true);
  if (rules.pull.sessions.length > 0 && last === -1) {
    throw new Error(`the ops pull: none of ${rules.pull.after.join(", ")} runs on ops`);
  }
  const pulled = rules.pull.sessions.map((id) => session(id, "the ops pull").id);
  queues.ops = [...head.ops.slice(0, last + 1), ...pulled, ...head.ops.slice(last + 1)];
  for (const lane of lanes) queues[lane] = [...head[lane], ...queues[lane]];

  // §4 milestones.
  const milestones = parseMilestones(programme).map((row) => {
    const where = `§4 ${row.id} Wave exit`;
    const wave = /^W(\d)$/.exec(row.exit)?.[1];
    const named = rules.midWave[row.id];
    const middle = /^mid-W(\d)$/.exec(row.exit)?.[1];
    if (wave === undefined && (named === undefined || middle === undefined)) {
      throw new Error(`${where}: "${row.exit}" is not a wave exit the forecast knows`);
    }
    knownWave(Number(wave ?? middle), where);
    const excluded = new Set(
      (rules.excludes[row.id] ?? []).map((id) => session(id, `${row.id} exclusion`).id),
    );
    const members =
      wave === undefined
        ? (named ?? []).flatMap((reference) => {
            const ids = expand(reference, sessions);
            if (ids.length === 0)
              throw new Error(`${where}: ${reference} has no scheduled session`);
            return ids.map((id) => session(id, where).id);
          })
        : sessions.filter((one) => one.wave <= Number(wave)).map((one) => one.id);
    const kept = members.filter((id) => !excluded.has(id));
    if (kept.length === 0) throw new Error(`${where}: ${row.id} has no session`);
    return { id: row.id, commitment: row.commitment, members: compress(kept, sessions) };
  });

  for (const reference of [...rules.steps.flatMap((step) => step.until), ...rules.pull.after]) {
    if (expand(reference, sessions).every((id) => !byId.has(id))) {
      throw new Error(`the rules name ${reference}, which is not a scheduled session or block`);
    }
  }
  if (rules.steps.at(-1)?.until.length !== 0) {
    throw new Error("the rules' last concurrency step must have an empty `until`");
  }

  return {
    sessions,
    queues,
    steps: rules.steps.map((step) => ({ ...step, until: [...step.until] })),
    pull: { sessions: pulled, after: [...rules.pull.after] },
    milestones,
    tickets: [...tickets.entries()]
      .map(([code, gates]) => ({ code, gates: compress(gates, sessions) }))
      .sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true })),
    outside,
  };
}

// ── a graph read back from JSON ─────────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${where} is not an object`);
  return value;
}

function list(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${where} is not a list`);
  return value;
}

function text(value: unknown, where: string): string {
  if (typeof value !== "string") throw new Error(`${where} is not a string`);
  return value;
}

function count(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${where} is not a count`);
  }
  return value;
}

const texts = (value: unknown, where: string): string[] =>
  list(value, where).map((one, index) => text(one, `${where}[${index}]`));

/** The graph `--graph` printed, checked field by field; a missing or mistyped field is named. */
export function readGraph(value: unknown): Graph {
  const graph = record(value, "graph");
  const queues = record(graph.queues, "graph.queues");
  const pull = record(graph.pull, "graph.pull");
  return {
    sessions: list(graph.sessions, "graph.sessions").map((one, index) => {
      const where = `graph.sessions[${index}]`;
      const session = record(one, where);
      const lane = text(session.lane, `${where}.lane`);
      if (!isLane(lane)) throw new Error(`${where}.lane "${lane}" is not a lane`);
      return {
        id: text(session.id, `${where}.id`),
        block: text(session.block, `${where}.block`),
        name: text(session.name, `${where}.name`),
        wave: count(session.wave, `${where}.wave`),
        lane,
        deps: texts(session.deps, `${where}.deps`),
      };
    }),
    queues: {
      ops: texts(queues.ops, "graph.queues.ops"),
      A: texts(queues.A, "graph.queues.A"),
      B: texts(queues.B, "graph.queues.B"),
      C: texts(queues.C, "graph.queues.C"),
    },
    steps: list(graph.steps, "graph.steps").map((one, index) => {
      const where = `graph.steps[${index}]`;
      const step = record(one, where);
      return {
        cap: count(step.cap, `${where}.cap`),
        ops: count(step.ops, `${where}.ops`),
        until: texts(step.until, `${where}.until`),
      };
    }),
    pull: {
      sessions: texts(pull.sessions, "graph.pull.sessions"),
      after: texts(pull.after, "graph.pull.after"),
    },
    milestones: list(graph.milestones, "graph.milestones").map((one, index) => {
      const where = `graph.milestones[${index}]`;
      const milestone = record(one, where);
      return {
        id: text(milestone.id, `${where}.id`),
        commitment: text(milestone.commitment, `${where}.commitment`),
        members: texts(milestone.members, `${where}.members`),
      };
    }),
    tickets: list(graph.tickets, "graph.tickets").map((one, index) => {
      const where = `graph.tickets[${index}]`;
      const ticket = record(one, where);
      return {
        code: text(ticket.code, `${where}.code`),
        gates: texts(ticket.gates, `${where}.gates`),
      };
    }),
    outside: texts(graph.outside, "graph.outside"),
  };
}
