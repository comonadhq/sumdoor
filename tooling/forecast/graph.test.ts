import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  type Edge,
  type Graph,
  ledgerBlocks,
  parseBriefSessions,
  parseDependsOn,
  parseGraph,
  parseLaneCell,
  parseLedger,
  parseMilestones,
  parseSpans,
  QUEUES,
  readGraph,
  RULES,
  type Rules,
} from "./graph";
import { simulate } from "./schedule";

const ROOT = resolve(import.meta.dir, "../..");
const PROGRAMME = readFileSync(join(ROOT, "docs/product/programme.md"), "utf8");
const brief = (block: string) =>
  readFileSync(join(ROOT, `docs/product/blocks/${block}.md`), "utf8");
const BRIEFS = new Map(ledgerBlocks(PROGRAMME).map((block) => [block, brief(block)]));

/** `B03/S3 → S4, S6` for a qualified reference, `B02 → *` for one that gates every session. */
const shown = (edges: Edge[]) =>
  edges.map((edge) => `${edge.on} → ${edge.qualified ? edge.gates.join(", ") : "*"}`);

const numbered = (count: number) => Array.from({ length: count }, (_, index) => `S${index + 1}`);

// ── a small plan, written the way programme.md and the stub briefs are ───────────────────────────

type Row = { block: string; place: string; estimate: string; deps: string; status?: string };
type Plan = {
  lanes: Record<string, [string, string, string]>;
  milestones: [id: string, exit: string, date: string][];
  rows: Row[];
};

function programme(plan: Plan): string {
  return [
    "# Programme",
    "",
    "## 2. Waves × lanes",
    "",
    "| Wave | Window | Spine | Lane A | Lane B | Lane C | Exit |",
    "|---|---|---|---|---|---|---|",
    "| **W0 Spine** | now | B01 | — | — | board: B02–B03 expanded | M0 |",
    ...Object.entries(plan.lanes).map(
      ([wave, [a, b, c]]) =>
        `| **${wave} Name** | later | spine PRs only | ${a} | ${b} | ${c} | M |`,
    ),
    "",
    "| Lane | Context | Stack lane |",
    "|---|---|---|",
    "| A | Ledger | `a` |",
    "",
    "## 4. Milestones",
    "",
    "| Milestone | Wave exit | Date | Forecast (P50 · P85) | What is true | Proof |",
    "|---|---|---|---|---|---|",
    ...plan.milestones.map(
      ([id, exit, date]) => `| **${id} — Name** | ${exit} | ${date} | — | a sentence | a proof |`,
    ),
    "",
    "## 5. Block ledger",
    "",
    "| Block | Title | Wave·lane | Estimate (sessions) | Depends on | Unblocks | Status |",
    "|---|---|---|---|---|---|---|",
    ...plan.rows.map(
      (row) =>
        `| [${row.block}](./blocks/${row.block}.md) | a title | ${row.place} | ${row.estimate} | ${row.deps} | — | ${row.status ?? "not started"} |`,
    ),
    "",
    "Totals: none.",
    "",
    "## 6. Tickets",
    "",
  ].join("\n");
}

const stub = (names: string[]) =>
  [
    "# Brief",
    "",
    "## Sessions",
    "",
    ...names.map((name) => `- ${name} — work`),
    "",
    "## Open questions",
    "",
  ].join("\n");

const NO_RULES: Rules = {
  runOrder: {},
  steps: [{ cap: 3, ops: 1, until: [] }],
  spineOnLane: {},
  pull: { sessions: [], after: [] },
  midWave: {},
  excludes: {},
};

const FIRST: Row = { block: "B01", place: "W0·spine", estimate: "2", deps: "T1" };
const BASE: Plan = {
  lanes: {
    W1: ["B02", "B03", "—"],
    W2: ["B02/S3", "—", "B04 (S1–S2) → B05 → B04/S3"],
  },
  milestones: [
    ["M0", "W0", "2026-11-02"],
    ["M1", "W1", "2026-11-25"],
    ["M2", "W2", "**2026-12-16** (re-set from 2026-12-01)"],
  ],
  rows: [
    FIRST,
    { block: "B02", place: "W1·A; S3 W2·A", estimate: "3", deps: "B01; T2 for S2" },
    { block: "B03", place: "W1·B", estimate: "2", deps: "B01, B02/S1 before S2, DZ-9" },
    { block: "B04", place: "W2·C", estimate: "3", deps: "B02, P1" },
    { block: "B05", place: "W2·C", estimate: "1", deps: "B04/S2" },
  ],
};
const SIZES: Record<string, number> = { B01: 2, B02: 3, B03: 2, B04: 3, B05: 1, B06: 1, B09: 2 };

function graphOf(plan: Plan, rules: Partial<Rules> = {}, briefs: Record<string, string> = {}) {
  const all = new Map(
    plan.rows.map((row) => [
      row.block,
      briefs[row.block] ?? stub(numbered(SIZES[row.block] ?? Number(row.estimate))),
    ]),
  );
  return parseGraph(programme(plan), all, { ...NO_RULES, ...rules });
}

const withRow = (block: string, change: Partial<Row>): Plan => ({
  ...BASE,
  rows: BASE.rows.map((row) => (row.block === block ? { ...row, ...change } : row)),
});

const deps = (graph: Graph, id: string) => graph.sessions.find((one) => one.id === id)?.deps;

describe("§5 Depends on", () => {
  test("the `T<n> for S<k>` form gates only the named session", () => {
    expect(parseDependsOn("B30", "B06, B25; T23 for S2", numbered(5))).toEqual([
      { kind: "block", on: "B06", gates: ["S1", "S2", "S3", "S4", "S5"], qualified: false },
      { kind: "block", on: "B25", gates: ["S1", "S2", "S3", "S4", "S5"], qualified: false },
      { kind: "ticket", on: "T23", gates: ["S2"], qualified: true },
    ]);
  });

  // The forms §5 uses, verbatim, each with the sessions its block lists.
  const lettered = (names: string[], after: string[]) =>
    names.flatMap((name) => (after.includes(name) ? [name, `${name}b`] : [name]));
  const forms: [block: string, cell: string, listed: string[], edges: string[]][] = [
    ["B01", "T2", numbered(2), ["T2 → *"]],
    [
      "B04",
      "B02; T5 for S2b; T6, T7 for S1, S2, S2b, S3, S4, S4b and S6; B03/S3 before S4b and S6",
      lettered(numbered(6), ["S2", "S4", "S5"]),
      [
        "B02 → *",
        "T5 → S2b",
        "T6 → S1, S2, S2b, S3, S4, S4b, S6",
        "T7 → S1, S2, S2b, S3, S4, S4b, S6",
        "B03/S3 → S4b, S6",
      ],
    ],
    [
      "B05",
      "B02; B04/S5 before S1; B04/S5b before S2b and S3b; B03/S2 before S5; B04/S4 before S5; B06/S4 before S6",
      lettered(numbered(6), ["S2", "S3"]),
      ["B02 → *", "B04/S5 → S1", "B04/S5b → S2b, S3b", "B03/S2 → S5", "B04/S4 → S5", "B06/S4 → S6"],
    ],
    [
      "B06",
      "B02, P4; B04/S5b before S1 and S5; B05/S2b before S4 and S5; B04/S6 before S6",
      lettered(numbered(6), ["S1", "S4"]),
      ["B02 → *", "P4 → *", "B04/S5b → S1, S5", "B05/S2b → S4, S5", "B04/S6 → S6"],
    ],
    [
      "B08",
      "B07, B05, B06, B04; B12/S1 for S4",
      numbered(5),
      ["B07 → *", "B05 → *", "B06 → *", "B04 → *", "B12/S1 → S4"],
    ],
    [
      "B10",
      "B02, B03, R13; B07 for S3",
      numbered(5),
      ["B02 → *", "B03 → *", "R13 → *", "B07 → S3"],
    ],
    [
      "B20",
      "B10, B14, B16/S11 before S1, B18/S8 before S1, B19, P2, R11, R12; B18/S9 before S3",
      numbered(10),
      [
        "B10 → S1",
        "B14 → S1",
        "B16/S11 → S1",
        "B18/S8 → S1",
        "B19 → *",
        "P2 → *",
        "R11 → *",
        "R12 → *",
        "B18/S9 → S3",
      ],
    ],
    [
      "B25",
      "B05, B06, B15, B16/S11 before S1, R6, R9; T8 for S10 and S11; T23 for S10; T9 for S12",
      numbered(12),
      [
        "B05 → S1",
        "B06 → S1",
        "B15 → S1",
        "B16/S11 → S1",
        "R6 → *",
        "R9 → *",
        "T8 → S10, S11",
        "T23 → S10",
        "T9 → S12",
      ],
    ],
    [
      "B27",
      "B08, B10, B11/S1, B12, B23, B13/B16, DZ-80, R13; T12, R18 for S7; T13 for S12, S15 and S16",
      numbered(16),
      [
        "B08 → *",
        "B10 → *",
        "B11/S1 → *",
        "B12 → *",
        "B23 → *",
        "B13 → *",
        "B16 → *",
        "DZ-80 → *",
        "R13 → *",
        "T12 → S7",
        "R18 → S7",
        "T13 → S12, S15, S16",
      ],
    ],
    [
      "B35",
      "B34, DZ-86; T26 for S8–S14",
      lettered(numbered(14), ["S1", "S7"]),
      ["B34 → *", "DZ-86 → *", "T26 → S8, S9, S10, S11, S12, S13, S14"],
    ],
  ];
  test.each(forms)("%s: `%s` gives its exact edges", (block, cell, listed, edges) => {
    expect(shown(parseDependsOn(block, cell, listed))).toEqual(edges);
  });

  test("each kind of reference is told apart, and `B13/B16` is both blocks", () => {
    const kinds = parseDependsOn("B27", "B13/B16, B11/S1, DZ-80, R13, G8, P5, T12", numbered(2));
    expect(kinds.map((edge) => `${edge.kind} ${edge.on}`)).toEqual([
      "block B13",
      "block B16",
      "session B11/S1",
      "decision DZ-80",
      "ticket R13",
      "ticket G8",
      "ticket P5",
      "ticket T12",
    ]);
  });

  test("a qualifier reaches back to the previous qualified reference, never past a semicolon", () => {
    expect(
      shown(parseDependsOn("B09", "B01, B02 for S1, B03, B04 before S2; B05", numbered(3))),
    ).toEqual(["B01 → S1", "B02 → S1", "B03 → S2", "B04 → S2", "B05 → *"]);
    expect(shown(parseDependsOn("B09", "B01; T1 for S2 and S3", numbered(3)))).toEqual([
      "B01 → *",
      "T1 → S2, S3",
    ]);
  });

  test("a range in a qualifier is read over the brief's order, lettered sessions included", () => {
    expect(shown(parseDependsOn("B09", "T1 for S1–S2", ["S1", "S1b", "S2", "S3"]))).toEqual([
      "T1 → S1, S1b, S2",
    ]);
  });

  test("an empty cell is written as a dash", () => {
    expect(parseDependsOn("B09", "—", numbered(2))).toEqual([]);
  });

  test("text it cannot read is an error naming the block and the text", () => {
    expect(() => parseDependsOn("B09", "B01, B02 after S1", numbered(2))).toThrow(
      '§5 B09 Depends on: cannot read "B02 after S1" in "B01, B02 after S1"',
    );
    expect(() => parseDependsOn("B09", "B01,B02", numbered(2))).toThrow(
      '§5 B09 Depends on: cannot read "B01,B02"',
    );
    expect(() => parseDependsOn("B09", "B01; ", numbered(2))).toThrow(
      '§5 B09 Depends on: cannot read "" in "B01; "',
    );
    expect(() => parseDependsOn("B09", "X7", numbered(2))).toThrow('cannot read "X7"');
  });

  test("a qualifier naming a session the block does not have is an error", () => {
    expect(() => parseDependsOn("B09", "T1 for S7", numbered(2))).toThrow(
      "§5 B09 Depends on: S7 is not a session of B09",
    );
    expect(() => parseDependsOn("B09", "T1 for S2–S1", numbered(2))).toThrow(
      "§5 B09 Depends on: the range S2–S1 runs backwards in B09",
    );
    expect(() => parseDependsOn("B09", "T1 for S1–S2 and S2", numbered(2))).toThrow(
      /^§5 B09 Depends on: S2 is named twice$/,
    );
  });
});

describe("session lists", () => {
  test("names joined by commas and `and`, and ranges with an en dash", () => {
    expect(parseSpans("S4 and S6")).toEqual([
      { from: "S4", to: "S4" },
      { from: "S6", to: "S6" },
    ]);
    expect(parseSpans("S1, S2, S7–S12")).toEqual([
      { from: "S1", to: "S1" },
      { from: "S2", to: "S2" },
      { from: "S7", to: "S12" },
    ]);
    expect(parseSpans("S2b")).toEqual([{ from: "S2b", to: "S2b" }]);
  });

  test("anything else is not a session list", () => {
    expect(parseSpans("S10 after M4 if late")).toBeNull();
    expect(parseSpans("S12–S13 on lane C")).toBeNull();
    expect(parseSpans("S1b first")).toBeNull();
    expect(parseSpans("S1-S3")).toBeNull();
    expect(parseSpans("")).toBeNull();
  });
});

describe("a brief's ## Sessions section", () => {
  const sessions = (body: string[]) =>
    parseBriefSessions(
      "B09",
      ["# Brief", "", "## Sessions", "", ...body, "", "## Open questions"].join("\n"),
    );

  test("a full brief's sessions are its ### S<id> headings, and its list items are steps", () => {
    expect(
      sessions([
        "### S1 — Root",
        "- **Scope:** the root",
        "- [x] 3a Service — a step",
        "### S2b — Lettered",
        "- [ ] 9 Tests",
      ]),
    ).toEqual(["S1", "S2b"]);
  });

  test("a stub's sessions are its top-level list items, bold or dashed", () => {
    expect(
      sessions(["Order: S1 first.", "", "- **S1** Schema", "  - a nested line", "- **S1b** More"]),
    ).toEqual(["S1", "S1b"]);
    expect(
      sessions(["- S1 — Schema", "  - S9 — a nested line is not a session", "- S2 — Doors"]),
    ).toEqual(["S1", "S2"]);
  });

  test("a range is every session in it, and one item may open several", () => {
    expect(sessions(["- S1 — One", "- S2–S4 — Three", "- S5 — Last"])).toEqual([
      "S1",
      "S2",
      "S3",
      "S4",
      "S5",
    ]);
    expect(sessions(["- S8–S9 — fr-FR; S10–S11 — es-ES; S12 — it-IT. The rest."])).toEqual([
      "S8",
      "S9",
      "S10",
      "S11",
      "S12",
    ]);
  });

  test("only the Sessions section is read, never the session log below it", () => {
    expect(
      parseBriefSessions(
        "B09",
        [
          "## Sessions",
          "",
          "### S1 — Root",
          "",
          "## Session log",
          "",
          "### S1 — 2026-10-08 · PR #1",
          "### S7 — x",
        ].join("\n"),
      ),
    ).toEqual(["S1"]);
  });

  test("what it cannot read is an error naming the brief and the text", () => {
    expect(() => sessions(["- S1 — One", "- Gate per session: green"])).toThrow(
      'B09.md Sessions: "- Gate per session: green" names no session',
    );
    expect(() => sessions(["### S1 — One", "### Notes"])).toThrow(
      'B09.md Sessions: "### Notes" names no session',
    );
    expect(() => sessions(["- S1 — One", "- S1 — Again"])).toThrow(
      "B09.md Sessions: S1 is listed twice",
    );
    expect(() => sessions(["- S4–S2 — Backwards"])).toThrow(
      'B09.md Sessions: "S4–S2" is not a range of numbered sessions',
    );
    expect(() => sessions(["- S1b–S3 — Lettered end"])).toThrow(
      "is not a range of numbered sessions",
    );
    expect(() => sessions(["- S3–S3 — One session written as a range"])).toThrow(
      'B09.md Sessions: "S3–S3" is not a range of numbered sessions',
    );
    expect(() => sessions(["- **S1**: Schema"])).toThrow(
      'B09.md Sessions: "- **S1**: Schema" names no session',
    );
    expect(sessions(["- **S1**", "- **S2** Doors"])).toEqual(["S1", "S2"]);
    expect(() =>
      parseBriefSessions("B09", "## Sessions\n\n- S1 — One\n\n## Sessions\n\n- S2 — Two\n"),
    ).toThrow("B09.md Sessions: expected one heading matching /^## Sessions$/, found 2");
    expect(() => sessions(["No list here."])).toThrow(
      "B09.md Sessions: the section lists no session",
    );
    expect(() => parseBriefSessions("B09", "# Brief\n\n## Goal\n")).toThrow(
      "B09.md Sessions: expected one heading matching /^## Sessions$/, found 0",
    );
  });
});

describe("§2 lane cells", () => {
  test("a block, a block with sessions after a slash or in parentheses, and a dash", () => {
    expect(parseLaneCell("§2", "B07 → B08 → B09/S1–S6")).toEqual([
      { block: "B07", spans: null },
      { block: "B08", spans: null },
      { block: "B09", spans: [{ from: "S1", to: "S6" }] },
    ]);
    expect(parseLaneCell("§2", "B25 (S1, S2, S7–S12) → B22b")).toEqual([
      {
        block: "B25",
        spans: [
          { from: "S1", to: "S1" },
          { from: "S2", to: "S2" },
          { from: "S7", to: "S12" },
        ],
      },
      { block: "B22b", spans: null },
    ]);
    expect(parseLaneCell("§2", "—")).toEqual([]);
  });

  test("a parenthesis that is not a session list is a note", () => {
    expect(parseLaneCell("§2", "B23 → B24 (S10 after M4 if late)")).toEqual([
      { block: "B23", spans: null },
      { block: "B24", spans: null },
    ]);
    expect(parseLaneCell("§2", "B32 (S1b first)")).toEqual([{ block: "B32", spans: null }]);
    expect(parseLaneCell("§2", "B27 (S12–S13 on lane C)")).toEqual([{ block: "B27", spans: null }]);
  });

  test("an item it cannot read is an error naming the cell and the item", () => {
    expect(() => parseLaneCell("§2 W1 Lane A", "B07 → the rest of B08")).toThrow(
      '§2 W1 Lane A: cannot read the item "the rest of B08"',
    );
    expect(() => parseLaneCell("§2 W1 Lane A", "B07, B08")).toThrow(
      'cannot read the item "B07, B08"',
    );
  });
});

describe("a small plan as a graph", () => {
  test("sessions, the order inside a block, lane queues, milestones and tickets", () => {
    expect(graphOf(BASE)).toEqual({
      sessions: [
        { id: "B01/S1", block: "B01", name: "S1", wave: 0, lane: "spine", deps: [] },
        { id: "B01/S2", block: "B01", name: "S2", wave: 0, lane: "spine", deps: ["B01/S1"] },
        { id: "B02/S1", block: "B02", name: "S1", wave: 1, lane: "A", deps: ["B01"] },
        { id: "B02/S2", block: "B02", name: "S2", wave: 1, lane: "A", deps: ["B02/S1", "B01"] },
        { id: "B02/S3", block: "B02", name: "S3", wave: 2, lane: "A", deps: ["B02/S2", "B01"] },
        { id: "B03/S1", block: "B03", name: "S1", wave: 1, lane: "B", deps: [] },
        {
          id: "B03/S2",
          block: "B03",
          name: "S2",
          wave: 1,
          lane: "B",
          deps: ["B03/S1", "B01", "B02/S1"],
        },
        { id: "B04/S1", block: "B04", name: "S1", wave: 2, lane: "C", deps: ["B02"] },
        { id: "B04/S2", block: "B04", name: "S2", wave: 2, lane: "C", deps: ["B04/S1", "B02"] },
        { id: "B04/S3", block: "B04", name: "S3", wave: 2, lane: "C", deps: ["B04/S2", "B02"] },
        { id: "B05/S1", block: "B05", name: "S1", wave: 2, lane: "C", deps: ["B04/S2"] },
      ],
      queues: {
        ops: ["B01/S1", "B01/S2"],
        A: ["B02/S1", "B02/S2", "B02/S3"],
        B: ["B03/S1", "B03/S2"],
        C: ["B04/S1", "B04/S2", "B05/S1", "B04/S3"],
      },
      steps: [{ cap: 3, ops: 1, until: [] }],
      pull: { sessions: [], after: [] },
      milestones: [
        { id: "M0", commitment: "2026-11-02", members: ["B01"] },
        { id: "M1", commitment: "2026-11-25", members: ["B01", "B02/S1", "B02/S2", "B03"] },
        { id: "M2", commitment: "2026-12-16", members: ["B01", "B02", "B03", "B04", "B05"] },
      ],
      tickets: [
        { code: "P1", gates: ["B04"] },
        { code: "T1", gates: ["B01"] },
        { code: "T2", gates: ["B02/S2"] },
      ],
      outside: [],
    });
  });

  test("a session waits for the nearest earlier session of its block that is not in a later wave", () => {
    const graph = graphOf({
      ...withRow("B02", { place: "W1·A; S2 W2·A" }),
      lanes: { ...BASE.lanes, W1: ["B02 (S1, S3)", "B03", "—"], W2: ["B02/S2", "—", "B04 → B05"] },
    });
    expect(deps(graph, "B02/S2")).toEqual(["B02/S1", "B01"]);
    expect(deps(graph, "B02/S3")).toEqual(["B02/S1", "B01"]);
    expect(graph.queues.A).toEqual(["B02/S1", "B02/S3", "B02/S2"]);
  });

  test("a qualified reference to a session of the same block replaces the order inside the block", () => {
    const graph = graphOf(withRow("B04", { deps: "B02, P1; B04/S1 before S3" }));
    expect(deps(graph, "B04/S3")).toEqual(["B04/S1", "B02"]);
    expect(deps(graph, "B04/S2")).toEqual(["B04/S1", "B02"]);
  });

  test("a bare block in a lane cell is its sessions of that wave and lane that the cell does not name elsewhere", () => {
    const graph = graphOf({
      ...BASE,
      lanes: { ...BASE.lanes, W2: ["B02", "—", "B04/S3 → B05 → B04"] },
    });
    expect(graph.queues.A).toEqual(["B02/S1", "B02/S2", "B02/S3"]);
    expect(graph.queues.C).toEqual(["B04/S3", "B05/S1", "B04/S1", "B04/S2"]);
    // One block with sessions of one wave on two lanes: each lane's bare item takes its own.
    const crossed = graphOf({
      ...withRow("B04", { place: "W2·C; S3 W2·A" }),
      lanes: { ...BASE.lanes, W2: ["B02/S3 → B04", "—", "B04 → B05"] },
    });
    expect(crossed.queues.A).toEqual(["B02/S1", "B02/S2", "B02/S3", "B04/S3"]);
    expect(crossed.queues.C).toEqual(["B04/S1", "B04/S2", "B05/S1"]);
  });

  test("the W0 row of §2's table is not read for lane items", () => {
    expect(programme(BASE)).toContain("| — | — | board: B02–B03 expanded | M0 |");
    expect(graphOf(BASE).queues.C).toEqual(["B04/S1", "B04/S2", "B05/S1", "B04/S3"]);
    expect(() =>
      graphOf({ ...BASE, lanes: { ...BASE.lanes, W2: ["B02/S3", "—", "board: B04 expanded"] } }),
    ).toThrow('§2 W2 Lane C: cannot read the item "board: B04 expanded"');
  });

  test("a block's run order, where the rules give one, orders its sessions and its queue", () => {
    const graph = graphOf(
      { ...BASE, lanes: { ...BASE.lanes, W2: ["B02/S3", "—", "B04 → B05"] } },
      { runOrder: { B04: ["S1", "S3", "S2"] } },
    );
    expect(graph.sessions.filter((one) => one.block === "B04").map((one) => one.name)).toEqual([
      "S1",
      "S3",
      "S2",
    ]);
    expect(deps(graph, "B04/S3")).toEqual(["B04/S1", "B02"]);
    expect(deps(graph, "B04/S2")).toEqual(["B04/S3", "B02"]);
    expect(graph.queues.C).toEqual(["B04/S1", "B04/S3", "B04/S2", "B05/S1"]);
    // Sessions a lane cell lists by name queue in the block's run order too.
    const named = graphOf(
      { ...BASE, lanes: { ...BASE.lanes, W2: ["B02/S3", "—", "B04 (S1–S3) → B05"] } },
      { runOrder: { B04: ["S1", "S3", "S2"] } },
    );
    expect(named.queues.C).toEqual(["B04/S1", "B04/S3", "B04/S2", "B05/S1"]);
    expect(() => graphOf(BASE, { runOrder: { B04: ["S1", "S2"] } })).toThrow(
      "B04: its run order (S1, S2) does not name the brief's sessions (S1, S2, S3)",
    );
  });

  test("spine blocks run on ops in ledger order, or open the lane the rules name", () => {
    const plan: Plan = {
      ...BASE,
      rows: [...BASE.rows, { block: "B06", place: "W2·spine", estimate: "1", deps: "B05" }],
    };
    expect(graphOf(plan).queues.ops).toEqual(["B01/S1", "B01/S2", "B06/S1"]);
    const moved = graphOf(plan, { spineOnLane: { B01: "A", B06: "C" } });
    expect(moved.queues.ops).toEqual([]);
    expect(moved.queues.A).toEqual(["B01/S1", "B01/S2", "B02/S1", "B02/S2", "B02/S3"]);
    expect(moved.queues.C.slice(0, 2)).toEqual(["B06/S1", "B04/S1"]);
  });

  test("the pull sits on ops after the last session of its gate, and stays on its own lane", () => {
    const plan: Plan = {
      ...BASE,
      rows: [...BASE.rows, { block: "B06", place: "W2·spine", estimate: "1", deps: "B05" }],
    };
    const graph = graphOf(plan, { pull: { sessions: ["B03/S1", "B02/S1"], after: ["B01"] } });
    expect(graph.queues.ops).toEqual(["B01/S1", "B01/S2", "B03/S1", "B02/S1", "B06/S1"]);
    expect(graph.queues.A).toEqual(["B02/S1", "B02/S2", "B02/S3"]);
    expect(graph.pull).toEqual({ sessions: ["B03/S1", "B02/S1"], after: ["B01"] });
    expect(graphOf(plan, { pull: { sessions: ["B03/S1"], after: ["B01/S1"] } }).queues.ops).toEqual(
      ["B01/S1", "B03/S1", "B01/S2", "B06/S1"],
    );
    expect(() => graphOf(plan, { pull: { sessions: ["B03/S1"], after: ["B02"] } })).toThrow(
      "the ops pull: none of B02 runs on ops",
    );
    expect(() => graphOf(plan, { pull: { sessions: ["B03/S9"], after: ["B01"] } })).toThrow(
      "the ops pull: B03/S9 is not a scheduled session",
    );
  });

  test("a mid-wave milestone has the members the rules name, and an exclusion leaves a session out", () => {
    const plan: Plan = {
      ...BASE,
      milestones: [...BASE.milestones, ["M3", "mid-W2", "2026-12-31"]],
    };
    const graph = graphOf(plan, {
      midWave: { M3: ["B04", "B05/S1"] },
      excludes: { M2: ["B05/S1"] },
    });
    expect(graph.milestones.at(-1)).toEqual({
      id: "M3",
      commitment: "2026-12-31",
      members: ["B04", "B05"],
    });
    expect(graph.milestones.find((one) => one.id === "M2")?.members).toEqual([
      "B01",
      "B02",
      "B03",
      "B04",
    ]);
    expect(() => graphOf(plan)).toThrow(
      '§4 M3 Wave exit: "mid-W2" is not a wave exit the forecast knows',
    );
    expect(() => graphOf(plan, { midWave: { M3: ["B08"] } })).toThrow(
      "§4 M3 Wave exit: B08 has no scheduled session",
    );
  });

  test("a post-M6 block is outside the forecast: not scheduled, its tickets kept, and nothing may wait for it", () => {
    const outside: Row = {
      block: "B09",
      place: "post-M6·spine; S2 any free lane",
      estimate: "2",
      deps: "B05; T9 for S2",
    };
    const graph = graphOf({ ...BASE, rows: [...BASE.rows, outside] });
    expect(graph.outside).toEqual(["B09"]);
    expect(graph.sessions.some((one) => one.block === "B09")).toBe(false);
    expect(graph.tickets.find((one) => one.code === "T9")).toEqual({ code: "T9", gates: [] });
    const waiting = withRow("B05", { deps: "B04/S2, B09" });
    expect(() => graphOf({ ...waiting, rows: [...waiting.rows, outside] })).toThrow(
      "§5 B05 Depends on: B09 is outside the forecast (post-M6)",
    );
    expect(() => graphOf(withRow("B05", { place: "W2·C; S1 any free lane" }))).toThrow(
      '§5 B05 Wave·lane: S1 is given no wave ("any free lane")',
    );
  });

  test("a dependency cycle is an error naming the sessions on it", () => {
    expect(() => graphOf(withRow("B02", { deps: "B01; B03/S2 before S1" }))).toThrow(
      "dependency cycle, each waiting for the next: B02/S1 → B03/S2 → B02/S1",
    );
    expect(() => graphOf(withRow("B01", { deps: "T1; B05/S1 before S2" }))).toThrow(
      "dependency cycle, each waiting for the next: B01/S2 → B05/S1 → B04/S2 → B04/S1 → B02/S1 → B01/S2",
    );
  });

  test("a brief whose session count is not §5's estimate is an error naming the block", () => {
    expect(() =>
      graphOf(withRow("B04", { estimate: "4" }), {}, { B04: stub(numbered(3)) }),
    ).toThrow("B04: the brief lists 3 sessions (S1, S2, S3) and §5's estimate is 4");
    expect(graphOf(withRow("B04", { estimate: "≤3" })).sessions).toHaveLength(11);
    expect(() => parseGraph(programme(BASE), new Map())).toThrow(
      "B01: no brief was given for the block",
    );
  });

  test("a lane session §2 lists nowhere, twice or on another lane is an error naming it", () => {
    const lanes = (w2: [string, string, string]): Plan => ({
      ...BASE,
      lanes: { ...BASE.lanes, W2: w2 },
    });
    expect(() => graphOf(lanes(["B02/S3", "—", "B04 (S1–S2) → B05"]))).toThrow(
      "B04/S3: §5 places it on lane C and §2 lists it 0 time(s) (on no lane)",
    );
    expect(() => graphOf(lanes(["B02/S3", "—", "B04 (S1–S2) → B05 → B04/S2–S3"]))).toThrow(
      "B04/S2: §5 places it on lane C and §2 lists it 2 time(s) (lane C)",
    );
    expect(() => graphOf(lanes(["B02/S3", "B04/S3", "B04 (S1–S2) → B05"]))).toThrow(
      "B04/S3: §5 places it on lane C and §2 lists it 1 time(s) (lane B)",
    );
    expect(() => graphOf(lanes(["B02/S3 → B01/S2", "—", "B04 → B05"]))).toThrow(
      "B01/S2: §5 places it on spine and §2 lists it on lane A",
    );
    expect(() => graphOf(lanes(["B02/S3", "B03", "B04 → B05"]))).toThrow(
      "§2 W2 Lane B: B03 has no session in W2 on lane B",
    );
    expect(() => graphOf(lanes(["B02/S3", "—", "B04 (S1–S3) → B05 → B04"]))).toThrow(
      "§2 W2 Lane C: B04 has no session in W2 on lane C that the cell does not name elsewhere",
    );
    expect(() => graphOf(lanes(["B02/S3", "—", "B04 → B05 → B08"]))).toThrow(
      "§2 W2 Lane C: B08 is not a scheduled block",
    );
    const outside: Row = { block: "B09", place: "post-M6·spine", estimate: "2", deps: "B05" };
    const withOutside = lanes(["B02/S3", "—", "B04 → B05 → B09"]);
    expect(() => graphOf({ ...withOutside, rows: [...withOutside.rows, outside] })).toThrow(
      "§2 W2 Lane C: B09 is not a scheduled block",
    );
  });

  test("sessions a lane cell names in the row of another wave than §5's are an error", () => {
    expect(() =>
      graphOf({
        ...BASE,
        lanes: { W1: ["B02 (S1–S3)", "B03", "—"], W2: ["—", "—", BASE.lanes.W2?.[2] ?? ""] },
      }),
    ).toThrow("§2 W1 Lane A: B02/S3 is listed in W1 and §5 runs it in W2");
  });

  test("a wave §2's table has no row for is an error, in a scheduled block's §5 cell and in §4", () => {
    const known = "is not a wave of §2's table (W0, W1, W2)";
    const extra: Row = { block: "B06", place: "W9·spine", estimate: "1", deps: "B05" };
    expect(() => graphOf({ ...BASE, rows: [...BASE.rows, extra] })).toThrow(
      `§5 B06 Wave·lane: W9 ${known}`,
    );
    expect(() => graphOf(withRow("B02", { place: "W1·A; S3 W7·A" }))).toThrow(
      `§5 B02 Wave·lane: W7 ${known}`,
    );
    const later = (exit: string): Plan => ({
      ...BASE,
      milestones: [...BASE.milestones, ["M3", exit, "2026-12-31"]],
    });
    expect(() => graphOf(later("W9"))).toThrow(`§4 M3 Wave exit: W9 ${known}`);
    expect(() => graphOf(later("mid-W9"), { midWave: { M3: ["B04"] } })).toThrow(
      `§4 M3 Wave exit: W9 ${known}`,
    );
    expect(() =>
      parseGraph(
        programme(BASE).replace("**W2 Name**", "**Later**"),
        new Map(BASE.rows.map((row) => [row.block, stub(numbered(SIZES[row.block] ?? 0))])),
        NO_RULES,
      ),
    ).toThrow('programme.md §2: "**Later**" does not name a wave');
  });

  test("a reference to a block or a session the ledger does not have is an error", () => {
    expect(() => graphOf(withRow("B05", { deps: "B08" }))).toThrow(
      "§5 B05 Depends on: B08 is not a block of the ledger",
    );
    expect(() => graphOf(withRow("B05", { deps: "B04/S7" }))).toThrow(
      "§5 B05 Depends on: B04/S7 is not a session of B04",
    );
    expect(() => graphOf(withRow("B04", { deps: "B04/S1" }))).toThrow(
      "§5 B04 Depends on: B04/S1 cannot gate every session of its own block",
    );
    expect(() => graphOf(withRow("B04", { deps: "B04 for S2" }))).toThrow(
      "§5 B04 Depends on: B04 cannot wait for itself",
    );
    expect(() => graphOf(withRow("B04", { deps: "B04/S2 before S2" }))).toThrow(
      "§5 B04 Depends on: B04/S2 cannot wait for itself",
    );
  });

  test("a ledger cell it cannot read is an error naming the block, the column and the text", () => {
    expect(() => graphOf(withRow("B03", { place: "W1·D" }))).toThrow(
      '§5 B03 Wave·lane: "W1·D" is not a wave and a lane',
    );
    expect(() => graphOf(withRow("B03", { place: "W1·B; S2 later" }))).toThrow(
      '§5 B03 Wave·lane: "S2 later" is not sessions followed by a wave and a lane',
    );
    expect(() => graphOf(withRow("B03", { place: "W1·B; S2 post-M6·spine" }))).toThrow(
      "§5 B03 Wave·lane: S2 is moved outside the forecast",
    );
    expect(() => graphOf(withRow("B03", { estimate: "about 2" }))).toThrow(
      '§5 B03 Estimate: "about 2" is not a number of sessions',
    );
    expect(() => graphOf(withRow("B03", { status: "done" }))).toThrow(
      '§5 B03 Status: "done" is not a status',
    );
    expect(() => graphOf({ ...BASE, rows: [...BASE.rows, FIRST] })).toThrow(
      "programme.md §5: B01 has two rows",
    );
    expect(() =>
      parseLedger(programme(BASE).replace("(./blocks/B05.md)", "(./blocks/B04.md)")),
    ).toThrow('programme.md §5: "[B05](./blocks/B04.md)" is not a block linked to its brief');
    expect(() => parseLedger(programme({ ...BASE, rows: [] }))).toThrow(
      "programme.md §5: the ledger has no row",
    );
  });

  test("the statuses of the vocabulary are read, with or without a pull request link", () => {
    const rows = parseLedger(
      programme({
        ...BASE,
        rows: [
          { ...FIRST, status: "merged — [#238](https://github.com/comonadhq/sumdoor/pull/238)" },
          {
            block: "B02",
            place: "W1·A",
            estimate: "3",
            deps: "B01",
            status: "in progress (S2) — [#41](https://github.com/comonadhq/sumdoor/pull/41)",
          },
          { block: "B03", place: "W1·B", estimate: "2", deps: "B01", status: "in progress (S1b)" },
          { block: "B04", place: "W2·C", estimate: "3", deps: "B02", status: "merged" },
        ],
      }),
    );
    expect(rows.map((row) => row.status)).toEqual([
      "merged",
      "in progress",
      "in progress",
      "merged",
    ]);
  });

  test("a milestone row it cannot read is an error naming the cell", () => {
    expect(() => graphOf({ ...BASE, milestones: [["M0", "W0", "soon"]] })).toThrow(
      '§4 M0 Date: "soon" holds no date',
    );
    expect(() => graphOf({ ...BASE, milestones: [["M0", "after W0", "2026-11-02"]] })).toThrow(
      '§4 M0 Wave exit: "after W0" is not a wave exit the forecast knows',
    );
    // Members the rules name do not excuse an exit that is not `mid-W<n>`.
    expect(() =>
      graphOf(
        { ...BASE, milestones: [["M0", "after W0", "2026-11-02"]] },
        { midWave: { M0: ["B01"] } },
      ),
    ).toThrow('§4 M0 Wave exit: "after W0" is not a wave exit the forecast knows');
    expect(() => graphOf({ ...BASE, milestones: [["M0", "W0", "2026-11-31"]] })).toThrow(
      '§4 M0 Date: "2026-11-31" is not a calendar date',
    );
    expect(() =>
      graphOf({ ...BASE, milestones: [...BASE.milestones, ["M1", "W2", "2026-12-31"]] }),
    ).toThrow("programme.md §4: M1 has two rows");
    expect(() => parseMilestones(programme(BASE).replace("**M1 — Name**", "M1 — Name"))).toThrow(
      'programme.md §4: "M1 — Name" does not name a milestone',
    );
    expect(() => graphOf(BASE, { excludes: { M0: ["B01/S1", "B01/S2"] } })).toThrow(
      "§4 M0 Wave exit: M0 has no session",
    );
    expect(parseMilestones(programme(BASE))[2]).toEqual({
      id: "M2",
      exit: "W2",
      commitment: "2026-12-16",
      proof: "a proof",
    });
  });

  test("a concurrency step naming a block the plan does not have, or an exclusion naming a session it does not have, is an error, and the last step's `until` must be empty", () => {
    expect(() =>
      graphOf(BASE, {
        steps: [
          { cap: 1, ops: 1, until: ["B08"] },
          { cap: 3, ops: 1, until: [] },
        ],
      }),
    ).toThrow("the rules name B08, which is not a scheduled session or block");
    expect(() => graphOf(BASE, { steps: [{ cap: 1, ops: 1, until: ["B01"] }] })).toThrow(
      "the rules' last concurrency step must have an empty `until`",
    );
    expect(() => graphOf(BASE, { excludes: { M1: ["B03/S4"] } })).toThrow(
      "M1 exclusion: B03/S4 is not a scheduled session",
    );
  });
});

describe("a graph read back from JSON", () => {
  const graph = graphOf(BASE);

  test("what --graph prints reads back as the same graph", () => {
    const printed: unknown = JSON.parse(JSON.stringify(graph, null, 2));
    expect(readGraph(printed)).toEqual(graph);
  });
});

describe("the tables of programme.md", () => {
  const text = programme(BASE);
  const briefs = new Map(
    BASE.rows.map((row) => [row.block, stub(numbered(SIZES[row.block] ?? 0))]),
  );
  const whole = parseGraph(text, briefs, NO_RULES);
  /** The one line of the plan that starts with `start`. */
  const line = (start: string): string => {
    const found = text.split("\n").filter((one) => one.startsWith(start));
    if (found.length !== 1) throw new Error(`${found.length} lines start with "${start}"`);
    return found[0] ?? "";
  };
  /** The plan with one line replaced, parsed. */
  const edited = (start: string, change: (row: string) => string) => {
    const row = line(start);
    return parseGraph(
      text.replace(row, () => change(row)),
      briefs,
      NO_RULES,
    );
  };
  const B05 = "| [B05](./blocks/B05.md)";
  const M2 = "| **M2 — Name**";
  const W2 = "| **W2 Name**";

  test("a blank line inside a table is an error naming the first row left below it", () => {
    expect(() => edited(B05, (row) => `\n${row}`)).toThrow(
      `programme.md §5: a row below the table's end belongs to no table: ${line(B05)}`,
    );
    expect(() => edited(M2, (row) => `\n${row}`)).toThrow(
      `programme.md §4: a row below the table's end belongs to no table: ${line(M2)}`,
    );
    expect(() => edited(W2, (row) => `\n${row}`)).toThrow(
      `programme.md §2: a row below the table's end belongs to no table: ${line(W2)}`,
    );
  });

  test("a row without its closing pipe, or a sentence straight under a row, is an error naming the line", () => {
    const open = (row: string) => row.replace(/ \|$/, "");
    expect(() => edited(B05, open)).toThrow(
      `programme.md §5: a line inside the table is not a row: ${open(line(B05))}`,
    );
    expect(() => edited(M2, open)).toThrow(
      `programme.md §4: a line inside the table is not a row: ${open(line(M2))}`,
    );
    expect(() => edited(W2, open)).toThrow(
      `programme.md §2: a line inside the table is not a row: ${open(line(W2))}`,
    );
    expect(() => edited(B05, (row) => `${row}\nTotals come next.`)).toThrow(
      "programme.md §5: a line inside the table is not a row: Totals come next.",
    );
  });

  test("a row with more or fewer cells than the header is an error naming the row", () => {
    const wide = (row: string) => row.replace("| a title |", "| a title | and more |");
    expect(() => edited(B05, wide)).toThrow(
      `programme.md §5: a row has 8 cells and the header has 7: ${wide(line(B05))}`,
    );
    const narrow = (row: string) => row.replace("| a sentence |", "|");
    expect(() => edited(M2, narrow)).toThrow(
      `programme.md §4: a row has 5 cells and the header has 6: ${narrow(line(M2))}`,
    );
  });

  test("a header with no |---| line under it is an error", () => {
    // §4's is the only table of the plan that is six columns wide.
    const rule = "\n|---|---|---|---|---|---|\n";
    expect(text.split(rule)).toHaveLength(2);
    expect(() => parseGraph(text.replace(rule, "\n"), briefs, NO_RULES)).toThrow(
      "programme.md §4: the table's header is not followed by a |---| line",
    );
  });

  test("an escaped pipe inside a cell is not the end of the cell", () => {
    expect(
      edited(B05, (row) => row.replace("a title", String.raw`a title \| in two parts`)),
    ).toEqual(whole);
  });

  test("a second table below, under its own header, is left alone, whatever its width", () => {
    const below = (width: number) =>
      [
        `|${" Edge |".repeat(width)}`,
        `|${"---|".repeat(width)}`,
        `|${" [B09](./blocks/B09.md) |".repeat(width)}`,
      ].join("\n");
    for (const width of [2, 7]) {
      expect(
        parseGraph(
          text.replace("Totals: none.", () => below(width)),
          briefs,
          NO_RULES,
        ),
      ).toEqual(whole);
    }
    // §2's own second table, three columns wide, sits under the waves table in every plan here.
    expect(text).toContain("| Lane | Context | Stack lane |\n|---|---|---|\n| A | Ledger | `a` |");
  });
});

describe("the live documents", () => {
  const ledger = parseLedger(PROGRAMME);
  const graph = parseGraph(PROGRAMME, BRIEFS);
  const waves = /^## 2\. Waves × lanes$[\s\S]*?^## 3\. /m.exec(PROGRAMME)?.[0] ?? "";
  const capacity = /^Capacity, stated once: .*$/m.exec(PROGRAMME)?.[0] ?? "";
  const blocksOf = (ids: string[]) => [...new Set(ids.map((id) => id.split("/")[0]))];

  test("every §5 row parses, each with a status of the vocabulary", () => {
    const rows = /^## 5\. Block ledger$[\s\S]*?^Totals: /m.exec(PROGRAMME)?.[0] ?? "";
    expect(ledger).toHaveLength(rows.split("\n").filter((line) => line.startsWith("| [B")).length);
    expect(ledger.length).toBeGreaterThan(0);
    for (const row of ledger) {
      expect(["not started", "in progress", "merged"]).toContain(row.status);
    }
  });

  test("every brief lists as many sessions as §5 estimates", () => {
    expect(
      ledger.map((row) => [row.block, parseBriefSessions(row.block, brief(row.block)).length]),
    ).toEqual(ledger.map((row) => [row.block, row.estimate]));
  });

  test("the sessions per wave are the numbers of §5's Totals line, with B34 at 12 and B35 outside", () => {
    const totals = /^Totals: (.*?) = \*\*(\d+) sessions\*\*/m.exec(PROGRAMME);
    const stated = [...(totals?.[1] ?? "").matchAll(/W(\d) (\d+)/g)].map((match) => [
      Number(match[1]),
      Number(match[2]),
    ]);
    expect(stated.length).toBeGreaterThan(0);
    const counted = stated.map(([wave]) => [
      wave,
      graph.sessions.filter((one) => one.wave === wave).length,
    ]);
    expect(counted).toEqual(stated);
    expect(graph.sessions).toHaveLength(Number(totals?.[2]));
    expect(graph.sessions.filter((one) => one.block === "B34")).toHaveLength(12);
    expect(graph.outside).toEqual(["B35"]);
    expect(graph.sessions.some((one) => one.block === "B35")).toBe(false);
  });

  test("every lane session sits in exactly one lane queue, its own, and every spine session in one queue", () => {
    for (const one of graph.sessions) {
      const lanes = (["A", "B", "C"] as const).filter((lane) =>
        graph.queues[lane].includes(one.id),
      );
      const queues = QUEUES.filter((queue) => graph.queues[queue].includes(one.id));
      if (one.lane === "spine") expect([one.id, queues.length]).toEqual([one.id, 1]);
      else expect([one.id, ...lanes]).toEqual([one.id, one.lane]);
    }
    for (const queue of QUEUES) {
      expect(new Set(graph.queues[queue]).size).toBe(graph.queues[queue].length);
    }
    const pulled = graph.sessions.filter(
      (one) => one.lane !== "spine" && graph.queues.ops.includes(one.id),
    );
    expect(pulled.map((one) => one.id).sort()).toEqual([...RULES.pull.sessions].sort());
  });

  test("the ops queue is B01 to B04, the pull, then B34; B05 opens lane A and B06 lane B", () => {
    expect(blocksOf(graph.queues.ops)).toEqual(["B01", "B02", "B03", "B04", "B10", "B07", "B34"]);
    const pullAt = graph.queues.ops.indexOf("B10/S1");
    expect(graph.queues.ops.slice(pullAt, pullAt + 4)).toEqual([...RULES.pull.sessions]);
    expect(blocksOf(graph.queues.A).slice(0, 2)).toEqual(["B05", "B07"]);
    expect(blocksOf(graph.queues.B).slice(0, 2)).toEqual(["B06", "B10"]);
    expect(blocksOf(graph.queues.C)).not.toContain("B05");
  });

  test("B04's run order is the one its brief and §2 state [control:C-order]", () => {
    const stated = /in the order (S5(?: → S\d+[a-z]?)+) \(DZ-83, DZ-89, DZ-94\)/
      .exec(brief("B04"))?.[1]
      ?.split(" → ");
    const onOps = /On `ops`, B04\/(S5b(?:, S\d+[a-z]?)+ and S\d+[a-z]?) run in that order \(DZ-94\)/
      .exec(waves)?.[1]
      ?.split(/, | and /);
    expect(brief("B04")).toContain("so they run first and second, before S1 (DZ-89)");
    expect(waves).toContain("B04/S5, the first B04 Session");
    expect(stated).toEqual([...(RULES.runOrder.B04 ?? [])]);
    expect(["S5", ...(onOps ?? [])]).toEqual([...(stated ?? [])]);
    expect([...(stated ?? [])].sort()).toEqual(parseBriefSessions("B04", brief("B04")).sort());
    const run = graph.sessions.filter((one) => one.block === "B04");
    expect(run.map((one) => one.name)).toEqual([...(stated ?? [])]);
    expect(run.map((one) => one.deps[0])).toEqual([
      "B02",
      ...run.slice(0, -1).map((one) => one.id),
    ]);
  });

  test("B04's Depends on gates T5 to S2b, T6 and T7 to the hosted Sessions, and B03/S3 to S4b and S6 [control:C-edges]", () => {
    const hosted = ["B04/S1", "B04/S2", "B04/S2b", "B04/S4", "B04/S3", "B04/S4b", "B04/S6"];
    const gates = (code: string) => graph.tickets.find((one) => one.code === code)?.gates;
    expect(gates("T5")).toEqual(["B04/S2b", "B19"]);
    expect(gates("T6")).toEqual(hosted);
    expect(gates("T7")).toEqual(hosted);
    const b04 = graph.sessions.filter((one) => one.block === "B04");
    expect(b04.filter((one) => one.deps.includes("B03/S3")).map((one) => one.id)).toEqual([
      "B04/S4b",
      "B04/S6",
    ]);
    expect(deps(graph, "B04/S4")).toEqual(["B04/S2b", "B02"]);
  });

  test("B16 runs S8b before S8, as its brief states [control:P-defer]", () => {
    const listed = parseBriefSessions("B16", brief("B16"));
    expect(brief("B16")).toContain(
      "S1–S7, then S8b before S8 (S8's countdown reads S8b's clock columns), then S11",
    );
    const swapped = listed.map((name) => (name === "S8" ? "S8b" : name === "S8b" ? "S8" : name));
    expect(listed.slice(7, 9)).toEqual(["S8", "S8b"]);
    expect(swapped).toEqual([...(RULES.runOrder.B16 ?? [])]);
    expect(graph.sessions.filter((one) => one.block === "B16").map((one) => one.name)).toEqual(
      swapped,
    );
    expect(deps(graph, "B16/S8b")?.[0]).toBe("B16/S7");
    expect(deps(graph, "B16/S8")?.[0]).toBe("B16/S8b");
    expect(deps(graph, "B16/S11")?.[0]).toBe("B16/S8");
    expect(waves).toContain("| B16 → B17 → B32 (S1b first) |");
    const queued = graph.queues.B.filter((id) => id.startsWith("B16/")).map((id) => id.slice(4));
    expect(queued).toEqual(swapped);
  });

  test("B32 runs S1b, S1, S5 and S10 first, as its brief and §2 state", () => {
    const listed = parseBriefSessions("B32", brief("B32"));
    const order = /^Order: .*$/m.exec(brief("B32"))?.[0] ?? "";
    expect(order.replace(/ \([^()]*\)/g, "")).toStartWith(
      "Order: S1b runs first, then S1, then S5 and S10's fallback rehearsal; all four merge before the go-live gate.",
    );
    expect(waves).toContain("B32 (S1b first)");
    const first = ["S1b", "S1", "S5", "S10"];
    const stated = [...first, ...listed.filter((name) => !first.includes(name))];
    expect(stated).toEqual([...(RULES.runOrder.B32 ?? [])]);
    expect(graph.sessions.filter((one) => one.block === "B32").map((one) => one.name)).toEqual(
      stated,
    );
    expect(graph.queues.B.filter((id) => id.startsWith("B32/"))).toEqual(
      stated.map((name) => `B32/${name}`),
    );
    expect(deps(graph, "B32/S1")?.[0]).toBe("B32/S1b");
    expect(deps(graph, "B32/S1b")?.some((dep) => dep.startsWith("B32/"))).toBe(false);
    expect(graph.tickets.find((one) => one.code === "T11")?.gates).toEqual(["B32"]);
  });

  test("a brief whose Sessions section opens a sentence with `Order` has its run order in the rules", () => {
    const stating = ledger
      .map((row) => row.block)
      .filter((block) => {
        const sessions = /^## Sessions$[\s\S]*?(?=^## )/m.exec(brief(block))?.[0] ?? "";
        return /(?:^|\. )Order[^.:]*:/m.test(sessions);
      });
    expect(stating).toEqual(["B16", "B32"]);
    expect(Object.keys(RULES.runOrder)).toEqual(["B04", ...stating]);
  });

  test("the W0 steps, the lanes of B05 and B06 and the ops pull are the ones the programme states", () => {
    expect(capacity).toContain(
      "W0's concurrency steps (1 until B02 merges, 2 until B04/S5, 3 after)",
    );
    expect(RULES.steps).toEqual([
      { cap: 1, ops: 1, until: ["B02"] },
      { cap: 2, ops: 2, until: ["B04/S5"] },
      { cap: 3, ops: 1, until: [] },
    ]);
    expect(waves).toContain("At most two run at once");
    expect(waves).toContain(
      "at most three sessions run concurrently: B05 on `a`, B06 on `b`, and on `ops`",
    );
    expect(RULES.spineOnLane).toEqual({ B05: "A", B06: "B" });
    expect(waves).toContain(
      "Once B03 and B04 have both merged, DZ-14's kit is complete, and the `ops` slot pulls W1 sessions whose *Depends on* are met and whose briefs are expanded: B10/S1, then B07/S1–S3",
    );
    expect(RULES.pull).toEqual({
      sessions: ["B10/S1", "B07/S1", "B07/S2", "B07/S3"],
      after: ["B03", "B04"],
    });
  });

  test("M3 is B20 and B21, as its Proof cell says, and M4 leaves B24/S10 out, as §2 says", () => {
    const milestones = parseMilestones(PROGRAMME);
    expect(milestones.map((one) => [one.id, one.exit])).toEqual([
      ["M0", "W0"],
      ["M1", "W1"],
      ["M2", "W2"],
      ["M3", "mid-W3"],
      ["M4", "W3"],
      ["M5", "W4"],
      ["M6", "W5"],
    ]);
    for (const one of milestones) expect(one.commitment).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(milestones.find((one) => one.id === "M3")?.proof.startsWith("B20, B21 merged")).toBe(
      true,
    );
    expect(RULES.midWave).toEqual({ M3: ["B20", "B21"] });
    expect(graph.milestones.find((one) => one.id === "M3")?.members).toEqual(["B20", "B21"]);
    expect(waves).toContain("B24 (S10 after M4 if late)");
    expect(RULES.excludes).toEqual({ M4: ["B24/S10"] });
    const m4 = graph.milestones.find((one) => one.id === "M4")?.members ?? [];
    expect(m4).not.toContain("B24");
    expect(m4).not.toContain("B24/S10");
    expect(m4).toContain("B24/S9");
    expect(graph.milestones.find((one) => one.id === "M5")?.members).toContain("B24");
  });

  test("no W0–W4 session waits directly or transitively on a W5 provider session or T40 [control:P-core-no-providers]", () => {
    const byId = new Map(graph.sessions.map((one) => [one.id, one]));
    const byBlock = new Map<string, string[]>();
    for (const one of graph.sessions) {
      const list = byBlock.get(one.block) ?? [];
      list.push(one.id);
      byBlock.set(one.block, list);
    }
    const transitiveDeps = (rootId: string): Set<string> => {
      const seen = new Set<string>();
      const stack = [...(byId.get(rootId)?.deps ?? [])];
      while (stack.length > 0) {
        const dep = stack.pop();
        if (dep === undefined) continue;
        const targets = byId.has(dep) ? [dep] : (byBlock.get(dep) ?? []);
        for (const target of targets) {
          if (seen.has(target)) continue;
          seen.add(target);
          for (const next of byId.get(target)?.deps ?? []) stack.push(next);
        }
      }
      return seen;
    };
    const w5Sessions = new Set(graph.sessions.filter((one) => one.wave === 5).map((one) => one.id));
    for (const id of [
      "B13/S1",
      "B16/S1",
      "B17/S1",
      "B25/S11",
      "B25/S12",
      "B26/S6",
      "B27/S13",
      "B32/S1",
    ]) {
      expect(w5Sessions.has(id)).toBe(true);
    }
    const violations = graph.sessions
      .filter((one) => one.wave < 5)
      .flatMap((one) =>
        [...transitiveDeps(one.id)]
          .filter((dep) => w5Sessions.has(dep))
          .map((dep) => `${one.id} -> ${dep}`),
      );
    expect(violations).toEqual([]);
    expect(graph.tickets.find((one) => one.code === "T40")?.gates).toEqual(["B16"]);
    const trace = simulate(graph, new Set(), () => ({ occupancy: 1, latency: 0 }));
    const providerIds = new Set(
      graph.sessions
        .filter(
          (one) =>
            one.wave === 5 && ["B13", "B16", "B17", "B25", "B26", "B27", "B32"].includes(one.block),
        )
        .map((one) => one.id),
    );
    const maxCoreFinish = Math.max(
      ...graph.sessions
        .filter((one) => one.wave < 5)
        .map((one) => trace.get(one.id)?.merge ?? Number.POSITIVE_INFINITY),
    );
    const minProviderStart = Math.min(
      ...[...providerIds].map((id) => trace.get(id)?.start ?? Number.NEGATIVE_INFINITY),
    );
    expect(minProviderStart).toBeGreaterThanOrEqual(maxCoreFinish);
    expect(() =>
      parseGraph(
        PROGRAMME.replace(
          "| [B09](./blocks/B09.md) | Transactions table, sheet, filters, bulk bar, cmdk search, export job + `export_transactions`, onboarding wizard content | W1·A; S7–S9 W1·C | 9 | B06,",
          "| [B09](./blocks/B09.md) | Transactions table, sheet, filters, bulk bar, cmdk search, export job + `export_transactions`, onboarding wizard content | W1·A; S7–S9 W1·C | 9 | B13/S5, B06,",
        ),
        BRIEFS,
      ),
    ).toThrow("dependency cycle");
  });

  test("B16b lands Notification core in W2/W3 ahead of W3/W4 consumers and W5 provider notices [control:P-notif-core]", () => {
    const b16b = graph.sessions.filter((one) => one.block === "B16b");
    expect(b16b.map((one) => `${one.name}:W${one.wave}·${one.lane}`)).toEqual([
      "S1:W2·B",
      "S2:W2·B",
      "S3:W3·B",
    ]);
    expect(deps(graph, "B16/S8")).toContain("B16b/S2");
    expect(deps(graph, "B17/S8")).toContain("B16b/S2");
    expect(deps(graph, "B20/S1")).toContain("B16b/S2");
    expect(deps(graph, "B25/S2")).toContain("B16b/S2");
    expect(deps(graph, "B29/S1")).toContain("B16b");
    expect(deps(graph, "B20/S1")?.some((dep) => dep.startsWith("B16/"))).toBe(false);
    expect(deps(graph, "B25/S2")?.some((dep) => dep.startsWith("B16/"))).toBe(false);
    expect(deps(graph, "B29/S1")?.includes("B16")).toBe(false);
  });

  test("every ticket a Depends on cell names is in the graph, and no decision is", () => {
    const named = new Set(ledger.flatMap((row) => row.dependsOn.match(/\b[TRGP]\d+\b/g) ?? []));
    expect(named.size).toBeGreaterThan(0);
    expect(graph.tickets.map((one) => one.code).sort()).toEqual([...named].sort());
    for (const ticket of graph.tickets) {
      for (const gate of ticket.gates) {
        expect(graph.sessions.some((one) => one.id === gate || one.block === gate)).toBe(true);
      }
    }
  });
});
