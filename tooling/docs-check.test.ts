import { describe, expect, test } from "bun:test";
import { checkCitations, checkHeaders, checkIndex } from "./docs-check/adr";
import { checkDecisionLog } from "./docs-check/decision-log";
import { checkLaneRanges } from "./docs-check/lane-ranges";
import { readTree } from "./docs-check/read";

const tree = readTree();

const INDEX = "docs/adr/README.md";
const RECORD = "docs/adr/0001-a-claim.md";
const LOG = "docs/product/decision-log.md";
const BRIEF = "docs/product/blocks/B01.md";
const PROGRAMME = "docs/product/programme.md";
const SCHEMAS = "packages/supabase/supabase/schemas";

const HEADER = [
  "- **Status:** Proposed · lands B01",
  "- **Date:** 2026-10-08",
  "- **Deciders:** owner",
  "- **Implements:** D1",
  "- **Context:** Access",
];

function record(header: readonly string[] = HEADER, body = "", title = "# 0001 — A claim"): string {
  return [title, "", ...header, "", "## Context", "", body, "", "### D1 — One", ""].join("\n");
}

function index(rows: readonly string[], allocated = "0001", free = "0002"): string {
  return [
    "# Index",
    "",
    "## Index",
    "",
    "| # | Claim | Status | Lands | Contexts |",
    "|---|---|---|---|---|",
    ...rows,
    "",
    `Reserved numbers: 0001–${allocated} are allocated; **${free} is the next free number**.`,
    "",
  ].join("\n");
}

const ROW = "| [0001](./0001-a-claim.md) | A claim | Proposed | B01 | Access |";

const ZERO_ROWS = [
  "| DZ-1 | One | 2026-10-08 | owner | ADR 0001 | B01 |",
  "| DZ-2 | Two | 2026-10-08 | evidence | `programme.md` §3 | B01 |",
];
const SESSION_ROWS = [
  "| DS-61 | Three | 2026-10-09 | session B01/S1 | ADR 0001 | B01/S1 |",
  "| DS-62 | Four | 2026-10-09 | session S0 — milestone forecast | `programme.md` | S0 |",
];

function log(
  zero = ZERO_ROWS,
  sessions = SESSION_ROWS,
  end = "the plan table ends at `D2`",
): string {
  const table = [
    "| # | Decision | Date | Decided by | Recorded in | Lands |",
    "|---|---|---|---|---|---|",
  ];
  return [
    "# Log",
    "",
    "## 1. Decision zero",
    "",
    `Rows cite DZ-<n> (${end}).`,
    "",
    ...table,
    ...zero,
    "",
    "## 6. Session decisions",
    "",
    ...table,
    ...sessions,
    "",
  ].join("\n");
}

function docsOf(changes: Record<string, string | null> = {}): Map<string, string> {
  const docs = new Map<string, string>([
    [INDEX, index([ROW])],
    [RECORD, record()],
    [LOG, log()],
    [PROGRAMME, "# Programme\n"],
  ]);
  for (const [path, text] of Object.entries(changes)) {
    if (text === null) docs.delete(path);
    else docs.set(path, text);
  }
  return docs;
}

const FILES = [INDEX, RECORD, LOG, PROGRAMME];

describe("adr index", () => {
  test("the real tree has no red line", () => {
    expect(checkIndex(tree.docs)).toEqual([]);
  });

  test("an index whose rows, files, Status copies and Reserved numbers agree passes", () => {
    expect(checkIndex(docsOf())).toEqual([]);
  });

  test("a record with no row reds", () => {
    const docs = docsOf({
      "docs/adr/0002-b-claim.md": record(HEADER, "", "# 0002 — B claim"),
      [INDEX]: index([ROW], "0002", "0003"),
    });
    expect(checkIndex(docs)).toEqual([
      "docs/adr/0002-b-claim.md:1: has no row in docs/adr/README.md's Index",
    ]);
  });

  test("a row with no file reds", () => {
    const docs = docsOf({
      [INDEX]: index([ROW, "| [0002](./0002-b-claim.md) | B | Proposed | B01 | Access |"]),
    });
    expect(checkIndex(docs)).toEqual([
      "docs/adr/README.md:8: the row for 0002 links ./0002-b-claim.md, which is not a file",
    ]);
  });

  test("a row whose link text and file number differ reds", () => {
    const docs = docsOf({
      [INDEX]: index(["| [0002](./0001-a-claim.md) | A | Proposed | B01 | Access |"]),
    });
    expect(checkIndex(docs)).toEqual([
      'docs/adr/README.md:7: "[0002](./0001-a-claim.md)" is not [NNNN](./NNNN-<claim>.md)',
      "docs/adr/0001-a-claim.md:1: has no row in docs/adr/README.md's Index",
    ]);
  });

  test("a file in docs/adr that is not an NNNN-<claim>.md record reds", () => {
    expect(checkIndex(docsOf({ "docs/adr/notes.md": "# Notes\n" }))).toEqual([
      "docs/adr/notes.md:1: is neither the index nor an NNNN-<claim>.md record",
    ]);
  });

  test("Proposed in the header and Accepted · B01 in the row red", () => {
    const docs = docsOf({
      [INDEX]: index(["| [0001](./0001-a-claim.md) | A | Accepted · B01 | B01 | Access |"]),
    });
    expect(checkIndex(docs)).toEqual([
      'docs/adr/README.md:7: 0001\'s Status is "Accepted · B01" here and "Proposed" in its header',
    ]);
  });

  test("Accepted · B01 in the header and Accepted · B02 in the row red: the stamp is compared too", () => {
    const header = ["- **Status:** Accepted · B01 (a note)", ...HEADER.slice(1)];
    const docs = docsOf({
      [RECORD]: record(header),
      [INDEX]: index(["| [0001](./0001-a-claim.md) | A | Accepted · B02 | B01 | Access |"]),
    });
    expect(checkIndex(docs)).toEqual([
      'docs/adr/README.md:7: 0001\'s Status is "Accepted · B02" here and "Accepted · B01" in its header',
    ]);
  });

  test("a Lands cell other than the first block the Status line names reds", () => {
    const header = ["- **Status:** Proposed · lands B01 (§D2 B03)", ...HEADER.slice(1)];
    const docs = docsOf({
      [RECORD]: record(header),
      [INDEX]: index(["| [0001](./0001-a-claim.md) | A | Proposed | B03 | Access |"]),
    });
    expect(checkIndex(docs)).toEqual([
      'docs/adr/README.md:7: 0001\'s Lands is "B03" here and "B01" in its header',
    ]);
  });

  test("a Reserved numbers sentence that does not follow the highest number reds", () => {
    expect(checkIndex(docsOf({ [INDEX]: index([ROW], "0001", "0003") }))).toEqual([
      'docs/adr/README.md: the Reserved numbers sentence must say "0001–0001 are allocated" and "**0002 is the next free number**"',
    ]);
  });
});

describe("adr headers", () => {
  const headers = (header: readonly string[], changes: Record<string, string> = {}) =>
    checkHeaders(docsOf({ [RECORD]: record(header), ...changes }));

  test("the real tree has no red line", () => {
    expect(checkHeaders(tree.docs)).toEqual([]);
  });

  test("a header with every required field in ADR 0010 D2's order passes", () => {
    expect(headers(HEADER)).toEqual([]);
  });

  test.each(["Status", "Date", "Deciders", "Implements", "Context"])(
    "a header with no %s field reds",
    (name) => {
      const header = HEADER.filter((line) => !line.startsWith(`- **${name}:**`));
      expect(headers(header)).toEqual([`${RECORD}:1: the header has no "${name}" field`]);
    },
  );

  test("a field out of ADR 0010 D2's order reds", () => {
    const [status = "", date = "", ...rest] = HEADER;
    expect(headers([date, status, ...rest])).toEqual([
      `${RECORD}:4: "Status" follows "Date", and ADR 0010 D2 puts it before`,
    ]);
  });

  test("a field ADR 0010 D2 does not name reds, and so does a list item that is no field", () => {
    expect(
      headers([...HEADER.slice(0, 4), "- **Owner:** owner", "- a loose item", HEADER[4] ?? ""]),
    ).toEqual([
      `${RECORD}:7: "Owner" is not a header field of ADR 0010 D2`,
      `${RECORD}:8: "- a loose item" is not a header field`,
    ]);
  });

  test("a repeated field reds, but Amended and Amended by repeat", () => {
    const header = [
      ...HEADER.slice(0, 2),
      "- **Date:** 2026-10-09",
      ...HEADER.slice(2, 4),
      "- **Amended:** 2026-10-08 by DZ-1 — one",
      "- **Amended by:** 0002 — one",
      "- **Amended:** 2026-10-09 by DZ-2 — two",
      "- **Amended by:** 0003 — two",
      HEADER[4] ?? "",
    ];
    expect(headers(header)).toEqual([`${RECORD}:5: the header repeats "Date"`]);
  });

  test("a Status of none of ADR 0010 D2's forms reds", () => {
    expect(headers(["- **Status:** Draft", ...HEADER.slice(1)])).toEqual([
      `${RECORD}:3: Status "Draft" is none of ADR 0010 D2's forms`,
    ]);
  });

  test("a Date that is not a calendar date reds", () => {
    expect(headers([HEADER[0] ?? "", "- **Date:** 2026-02-30", ...HEADER.slice(2)])).toEqual([
      `${RECORD}:4: Date "2026-02-30" is not a YYYY-MM-DD date`,
    ]);
  });

  test("a title that does not open with the record's number reds", () => {
    const docs = docsOf({ [RECORD]: record(HEADER, "", "# 0002 — A claim") });
    expect(checkHeaders(docs)).toEqual([`${RECORD}:1: the title does not open with "# 0001 — "`]);
  });

  const landed = (value: string, status = HEADER[0] ?? "") =>
    headers([status, ...HEADER.slice(1, 4), `- **Landed:** ${value}`, HEADER[4] ?? ""]);

  test("an in part Landed line that names a §Dn passes, and one that names none reds", () => {
    expect(landed("in part · B01 — §D1 (B01/S1)")).toEqual([]);
    expect(landed("in part · B01 — the scaffold")).toEqual([
      `${RECORD}:7: the "in part" Landed line names no §Dn (ADR 0010 D5)`,
    ]);
  });

  test("a bare B<nn> Landed line passes on an Accepted record and reds on a Proposed one", () => {
    expect(landed("B01 — §D1", "- **Status:** Accepted · B01")).toEqual([]);
    expect(landed("B01 — §D1")).toEqual([
      `${RECORD}:7: Landed opens with neither "none yet · B<nn> — " nor "in part · B<nn> — " (a bare "B<nn> — " only on an Accepted record)`,
    ]);
  });

  const amended = (entry: string, landedLine: string | null) =>
    headers(
      [
        ...HEADER.slice(0, 4),
        `- **Amended:** ${entry}`,
        ...(landedLine === null ? [] : [`- **Landed:** ${landedLine}`]),
        HEADER[4] ?? "",
      ],
      { [BRIEF]: "## Session log\n\n### S1 — 2026-10-08 · PR #1 · merged 2026-10-09\n" },
    );

  test("an Amended line on a record with no Landed line passes, whatever its date", () => {
    expect(
      amended("2026-10-20 by DZ-1 — rewritten; 2026-10-21 by DZ-1/DZ-2 — again", null),
    ).toEqual([]);
  });

  test("an Amended entry dated after the landing block's first merge reds, and one on that day passes", () => {
    expect(amended("2026-10-09 by DZ-1 — rewritten", "in part · B01 — §D1")).toEqual([]);
    expect(
      amended("2026-10-08 by DZ-1 — one; 2026-10-10 by DZ-2 — two", "in part · B01 — §D1"),
    ).toEqual([
      `${RECORD}:7: the Amended entry of 2026-10-10 is dated after B01's first merge on 2026-10-09: ADR 0010 D6 rewrites only an unbuilt record`,
    ]);
  });

  test("an Amended entry that cites no §1 row or is not <date> by DZ-<n> reds", () => {
    expect(
      amended("2026-10-08 by DZ-1 and DZ-9 — one; 2026-10-08 by the owner — two", null),
    ).toEqual([
      `${RECORD}:7: the Amended entry of 2026-10-08 cites DZ-9, which is no row of docs/product/decision-log.md §1`,
      `${RECORD}:7: the Amended entry "2026-10-08 by the owner — two…" is not "<date> by DZ-<n> — <what>"`,
    ]);
  });
});

describe("adr citations", () => {
  const citations = (body: string, path = RECORD) =>
    checkCitations(docsOf(path === RECORD ? { [RECORD]: record(HEADER, body) } : { [path]: body }));

  test("the real tree has no red line", () => {
    expect(checkCitations(tree.docs)).toEqual([]);
  });

  test("a planted §D9 in an ADR without a ### D9 reds, and §D1 passes", () => {
    expect(citations("As §D1 says, and as §D9 says.")).toEqual([
      `${RECORD}:11: §D9 has no "### D9" heading in this file`,
    ]);
  });

  test("a §D9 inside a code span or a fenced block passes", () => {
    expect(citations("Write `§D9` here.\n\n```\n§D9\n```")).toEqual([]);
  });

  test("ADR NNNN Dn resolves against that ADR's headings, in any doc and in AGENTS.md", () => {
    expect(citations("See ADR 0001 D1 and ADR 0001 D1–D9.", "docs/product/glossary.md")).toEqual([
      'docs/product/glossary.md:1: ADR 0001 D9 has no "### D9" heading in docs/adr/0001-a-claim.md',
    ]);
    expect(citations("See ADR 0001 D9.", "AGENTS.md")).toEqual([
      'AGENTS.md:1: ADR 0001 D9 has no "### D9" heading in docs/adr/0001-a-claim.md',
    ]);
  });

  test("a bare ADR NNNN with no file reds, and a file outside docs and AGENTS.md is not read", () => {
    expect(citations("See ADR 0099.", "docs/product/glossary.md")).toEqual([
      "docs/product/glossary.md:1: ADR 0099 has no file in docs/adr",
    ]);
    expect(citations("See ADR 0099.", "README.md")).toEqual([]);
  });

  test("a bare D<n> inside an ADR resolves against decision-log.md §1 up to its plan table's end", () => {
    expect(citations("### D3 — Three\n\nImplements D2, DZ-3 and ADR 0001 D3.")).toEqual([]);
    expect(citations("Implements D3.")).toEqual([
      `${RECORD}:11: D3 is not a plan decision of docs/product/decision-log.md §1, whose plan table ends at D2`,
    ]);
    expect(citations("Implements D3.", "docs/product/glossary.md")).toEqual([]);
  });

  test("a decision log that does not say where the plan table ends reds", () => {
    expect(checkCitations(docsOf({ [LOG]: log(ZERO_ROWS, SESSION_ROWS, "no end") }))).toEqual([
      'docs/product/decision-log.md: §1 does not say "the plan table ends at `D<n>`"',
    ]);
  });
});

describe("decision-log", () => {
  const decisionLog = (zero = ZERO_ROWS, sessions = SESSION_ROWS) =>
    checkDecisionLog(docsOf({ [LOG]: log(zero, sessions) }), FILES);

  test("the real tree has no red line", () => {
    expect(checkDecisionLog(tree.docs, tree.files)).toEqual([]);
  });

  test("rows with gap-free ids, known deciders, resolving Recorded in values and Lands values pass", () => {
    expect(decisionLog()).toEqual([]);
  });

  test("a gap in the DZ ids reds", () => {
    expect(
      decisionLog([ZERO_ROWS[0] ?? "", "| DZ-3 | Three | 2026-10-08 | owner | ADR 0001 | B01 |"]),
    ).toEqual([`${LOG}:10: DZ-3 follows DZ-1: the ids skip DZ-2`]);
  });

  test("a repeated id reds", () => {
    expect(decisionLog([ZERO_ROWS[0] ?? "", ZERO_ROWS[0] ?? "", ZERO_ROWS[1] ?? ""])).toEqual([
      `${LOG}:10: DZ-1 repeats the id of line 9`,
    ]);
  });

  test("DS rows out of id order red, and a gap between DS ids passes", () => {
    expect(
      decisionLog(ZERO_ROWS, [
        SESSION_ROWS[0] ?? "",
        "| DS-70 | Five | 2026-10-09 | session B02/S1 | ADR 0001 | B02/S1 |",
      ]),
    ).toEqual([]);
    expect(decisionLog(ZERO_ROWS, [SESSION_ROWS[1] ?? "", SESSION_ROWS[0] ?? ""])).toEqual([
      `${LOG}:17: DS-61 follows DS-62: the rows are not in id order`,
    ]);
  });

  test("an id cell that is not DZ-<n> reds", () => {
    expect(
      decisionLog([ZERO_ROWS[0] ?? "", "| DZ-x | Two | 2026-10-08 | owner | ADR 0001 | B01 |"]),
    ).toEqual([`${LOG}:10: "DZ-x" is not a DZ-<n> id`]);
  });

  test.each([
    ["decider", "| DZ-2 | Two | 2026-10-08 |  | ADR 0001 | B01 |", "DZ-2 has no decider"],
    [
      "Recorded in",
      "| DZ-2 | Two | 2026-10-08 | owner |  | B01 |",
      "DZ-2 has no Recorded in value",
    ],
    ["Lands", "| DZ-2 | Two | 2026-10-08 | owner | ADR 0001 |  |", "DZ-2 has no Lands value"],
  ])("an empty %s cell reds", (_, row, sentence) => {
    expect(decisionLog([ZERO_ROWS[0] ?? "", row])).toEqual([`${LOG}:10: ${sentence}`]);
  });

  test("a §1 decider outside the header's four and a §6 decider that is not a session red", () => {
    expect(
      decisionLog([
        ZERO_ROWS[0] ?? "",
        "| DZ-2 | Two | 2026-10-08 | session B01/S1 | ADR 0001 | B01 |",
      ]),
    ).toEqual([
      `${LOG}:10: DZ-2's decider "session B01/S1" is not "owner", "owner via grilling", "evidence", "owner (delegated)"`,
    ]);
    expect(
      decisionLog(ZERO_ROWS, [
        SESSION_ROWS[0] ?? "",
        "| DS-62 | Four | 2026-10-09 | owner | ADR 0001 | B01 |",
      ]),
    ).toEqual([
      `${LOG}:17: DS-62's decider "owner" is not "session B<nn>/S<n>" or "session S0 — <slug>", with an optional parenthesis`,
    ]);
    expect(
      decisionLog(ZERO_ROWS, [
        SESSION_ROWS[0] ?? "",
        "| DS-62 | Four | 2026-10-09 | session B02/S1 (owner-delegated) | ADR 0001 | B02 |",
      ]),
    ).toEqual([]);
  });

  test("a Recorded in value citing an ADR or a .md name that is no file reds", () => {
    expect(
      decisionLog([
        ZERO_ROWS[0] ?? "",
        "| DZ-2 | Two | 2026-10-08 | owner | ADR 0099; `nowhere.md` §1 | B01 |",
      ]),
    ).toEqual([
      `${LOG}:10: DZ-2's Recorded in cites ADR 0099, which has no file in docs/adr`,
      `${LOG}:10: DZ-2's Recorded in names nowhere.md, which is no file`,
    ]);
  });

  test("a row with five cells reds", () => {
    expect(decisionLog([ZERO_ROWS[0] ?? "", "| DZ-2 | Two | 2026-10-08 | owner | B01 |"])).toEqual([
      `${LOG} §1: a row has 5 cells and the header has 6: | DZ-2 | Two | 2026-10-08 | owner | B01 |`,
    ]);
  });
});

describe("lane ranges", () => {
  const programme = (...bands: string[]) =>
    [
      "# Programme",
      "",
      "## 3. Coordination rules",
      "",
      "3. **Schema file ranges**.",
      "",
      "   | Band | Context | Tables | Writer |",
      "   |---|---|---|---|",
      ...bands.map((band) => `   | \`${band}\` | Ledger | rows | B07 |`),
      "",
      "4. **Router ranges.**",
      "",
    ].join("\n");
  const ranges = (bands: string[], files: string[] = [`${SCHEMAS}/00_extensions.sql`]) =>
    checkLaneRanges(docsOf({ [PROGRAMME]: programme(...bands) }), files);

  test("the real tree has no red line", () => {
    expect(checkLaneRanges(tree.docs, tree.files)).toEqual([]);
  });

  test("bands that cover 00–99 once and a schema file inside one pass", () => {
    expect(ranges(["00–09", "10", "11–99"])).toEqual([]);
  });

  test("two bands that overlap red", () => {
    expect(ranges(["00–12", "10–99"])).toEqual([
      `${PROGRAMME}:10: the band \`10–99\` overlaps the band above it`,
    ]);
  });

  test("a gap between bands reds, and so does a schema file in it", () => {
    expect(ranges(["00–09", "12–99"], [`${SCHEMAS}/10_accounts.sql`])).toEqual([
      `${PROGRAMME}:10: no band holds 10–11`,
      `${SCHEMAS}/10_accounts.sql:1: 10_ lies in no band of programme.md §3 rule 3`,
    ]);
  });

  test("bands that stop before 99 red, and so does a band that runs backwards", () => {
    expect(ranges(["00–89"])).toEqual([`${PROGRAMME}: no band of §3 rule 3 holds 90–99`]);
    expect(ranges(["00–09", "99–10"])).toEqual([
      `${PROGRAMME}:10: the band \`99–10\` runs backwards`,
      `${PROGRAMME}: no band of §3 rule 3 holds 10–99`,
    ]);
  });

  test("a schema file not named NN_<name>.sql reds", () => {
    expect(
      ranges(["00–99"], [`${SCHEMAS}/extensions.sql`, "packages/supabase/supabase/config.toml"]),
    ).toEqual([`${SCHEMAS}/extensions.sql:1: is not named NN_<name>.sql (programme.md §3 rule 3)`]);
  });

  test("a band cell that is not `NN–NN` reds", () => {
    expect(ranges(["00–09", "ten"])).toEqual([
      `${PROGRAMME}:10: "\`ten\`" is not a band \`NN–NN\``,
    ]);
  });
});
