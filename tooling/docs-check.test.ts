import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkCitations, checkHeaders, checkIndex, checkLanded } from "./docs-check/adr";
import { checkAgentsMd, type Link } from "./docs-check/agents-md";
import { checkBriefShape, checkBriefsProgramme, checkDepsSymmetry } from "./docs-check/briefs";
import { checkDecisionLog } from "./docs-check/decision-log";
import {
  checkEventsCatalogued,
  type EventsCataloguedInput,
  readEventsCataloguedInput,
} from "./docs-check/events-catalogued";
import {
  checkForbiddenWords,
  findAliases,
  FIXTURES,
  git,
  GLOSSARY,
  isCopy,
  listScannedFiles,
  parseRules,
  type Rule,
  scanTenantAlias,
  SELF,
  skipped,
} from "./docs-check/forbidden-words";
import { checkLaneRanges } from "./docs-check/lane-ranges";
import { readLink, readTexts, readTree } from "./docs-check/read";
import { londonDate } from "./forecast/calendar";
import { REPO_ROOT } from "./never-name";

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
const THIRD_ZERO_ROW = "| DZ-3 | Three | 2026-10-08 | owner | ADR 0001 | B01 |";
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

describe("agents-md", () => {
  const SYMLINK: Link = { kind: "symlink", target: "AGENTS.md" };
  const lines = (count: number) => "line\n".repeat(count);

  test("the real tree has no red line", () => {
    expect(checkAgentsMd(tree.docs.get("AGENTS.md"), readLink("CLAUDE.md"))).toEqual([]);
  });

  test("an AGENTS.md of 300 lines passes and one of 301 reds", () => {
    expect(checkAgentsMd(lines(300), SYMLINK)).toEqual([]);
    expect(checkAgentsMd(`${lines(300)}last`, SYMLINK)).toEqual([
      "AGENTS.md:301: AGENTS.md has 301 lines; it holds at most 300",
    ]);
  });

  test("a CLAUDE.md that is a plain file, missing or a link elsewhere reds", () => {
    const must = "it must be a symlink to AGENTS.md (D52)";
    expect(checkAgentsMd(lines(1), { kind: "not a symlink" })).toEqual([
      `CLAUDE.md: is not a symlink; ${must}`,
    ]);
    expect(checkAgentsMd(undefined, { kind: "missing" })).toEqual([
      "AGENTS.md: the file is missing",
      `CLAUDE.md: the file is missing; ${must}`,
    ]);
    expect(checkAgentsMd(lines(1), { kind: "symlink", target: "README.md" })).toEqual([
      `CLAUDE.md: links to README.md; ${must}`,
    ]);
    expect(checkAgentsMd(lines(1), { kind: "symlink", target: "./AGENTS.md" })).toEqual([]);
  });

  test("a link is read as a symlink with its target, a plain file or nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "sumdoor-agents-md-"));
    try {
      writeFileSync(join(dir, "AGENTS.md"), "x\n");
      symlinkSync("AGENTS.md", join(dir, "CLAUDE.md"));
      expect(readLink("CLAUDE.md", dir)).toEqual(SYMLINK);
      expect(readLink("AGENTS.md", dir)).toEqual({ kind: "not a symlink" });
      expect(readLink("README.md", dir)).toEqual({ kind: "missing" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("adr index", () => {
  test("the real tree has no red line", () => {
    expect(checkIndex(tree.docs)).toEqual([]);
  });

  test("an index whose rows, files, Status copies and Reserved numbers agree passes", () => {
    expect(checkIndex(docsOf())).toEqual([]);
  });

  test("a fenced index table cannot supply the ADR index", () => {
    const fenced = index([ROW])
      .replace("## Index\n\n", "## Index\n\n```md\n")
      .replace("\n\nReserved numbers:", "\n\n```\n\nReserved numbers:");
    expect(checkIndex(docsOf({ [INDEX]: fenced }))).toEqual([
      `${INDEX}: no table with the columns # | Claim | Status | Lands | Contexts`,
    ]);
  });

  test("a fenced heading cannot declare the Index section", () => {
    expect(checkIndex(docsOf({ [INDEX]: ["```md", index([ROW]), "```"].join("\n") }))).toEqual([
      `${INDEX}: expected one heading matching /^## Index$/, found 0`,
    ]);
  });

  test("a fence marker with trailing text cannot expose fenced declarations", () => {
    const fenced = ["```md", "```example", index([ROW]), "```"].join("\n");
    expect(checkIndex(docsOf({ [INDEX]: fenced }))).toEqual([
      `${INDEX}: expected one heading matching /^## Index$/, found 0`,
    ]);
    const closed = ["```md", "example", "```  ", index([ROW])].join("\n");
    expect(checkIndex(docsOf({ [INDEX]: closed }))).toEqual([]);
  });

  test("fenced allocation examples do not allocate ADR numbers", () => {
    const fenced = index([ROW]).replace(/Reserved numbers:[^\n]+/, (line) =>
      ["```md", line, "```"].join("\n"),
    );
    expect(checkIndex(docsOf({ [INDEX]: fenced }))).toEqual([
      `${INDEX}: the Reserved numbers sentence must say "0001–0001 are allocated" and "**0002 is the next free number**"`,
    ]);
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

  test("a second row for one record reds", () => {
    expect(checkIndex(docsOf({ [INDEX]: index([ROW, ROW]) }))).toEqual([
      "docs/adr/README.md:8: 0001 repeats the row of line 7",
    ]);
  });

  test("a superseded record's row must read Superseded by the same number", () => {
    const header = ["- **Status:** Superseded by 0002", ...HEADER.slice(1)];
    const docs = (status: string) =>
      docsOf({
        [RECORD]: record(header),
        [INDEX]: index([`| [0001](./0001-a-claim.md) | A | ${status} | — | Access |`]),
      });
    expect(checkIndex(docs("Superseded by 0002"))).toEqual([]);
    expect(checkIndex(docs("Superseded by 0003"))).toEqual([
      'docs/adr/README.md:7: 0001\'s Status is "Superseded by 0003" here and "Superseded by 0002" in its header',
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

  test("fenced header examples do not supply required metadata, while inline field values stay intact", () => {
    const header = HEADER.map((line) => line.replace("D1", "`D1`"));
    expect(headers(header)).toEqual([]);
    expect(headers(["```md", ...header, "```"])).toEqual([
      `${RECORD}:1: the header has no "Status" field`,
      `${RECORD}:1: the header has no "Date" field`,
      `${RECORD}:1: the header has no "Deciders" field`,
      `${RECORD}:1: the header has no "Implements" field`,
      `${RECORD}:1: the header has no "Context" field`,
    ]);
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
      `${RECORD}:7: the "in part" Landed clause names no §Dn (ADR 0010 D5)`,
    ]);
  });

  test("each in part Landed clause needs its own decision citation [control:B03-clause]", () => {
    expect(landed("in part · B01 — §D1; in part · B02 — §D1")).toEqual([]);
    for (const value of [
      "in part · B01 — the scaffold; in part · B02 — §D1",
      "in part · B01 — §D1; in part · B02 — the scaffold",
    ]) {
      expect(landed(value)).toEqual([
        `${RECORD}:7: the "in part" Landed clause names no §Dn (ADR 0010 D5)`,
      ]);
    }
    expect(
      landed("B01 — §D1; in part · B02 — the scaffold", "- **Status:** Accepted · B01"),
    ).toEqual([`${RECORD}:7: the "in part" Landed clause names no §Dn (ADR 0010 D5)`]);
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

  test("Amended dates must exist in the calendar, including each entry", () => {
    expect(amended("2028-02-29 by DZ-1 — rewritten", null)).toEqual([]);
    expect(amended("2026-02-28 by DZ-1 — one; 2026-02-30 by DZ-2 — two", null)).toEqual([
      `${RECORD}:7: Amended date "2026-02-30" is not a YYYY-MM-DD date`,
    ]);
  });

  test("an Amended entry dated after the landing block's first merge reds, and one on that day passes", () => {
    expect(amended("2026-10-09 by DZ-1 — rewritten", "in part · B01 — §D1")).toEqual([]);
    expect(
      amended("2026-10-08 by DZ-1 — one; 2026-10-10 by DZ-2 — two", "in part · B01 — §D1"),
    ).toEqual([
      `${RECORD}:7: the Amended entry of 2026-10-10 is dated after B01's first merge on 2026-10-09: ADR 0010 D6 rewrites only an unbuilt record`,
    ]);
  });

  test("the landing date is the earliest merge over every session row and every Landed clause", () => {
    const amendedOn = (date: string, landedLine: string) =>
      headers(
        [
          ...HEADER.slice(0, 4),
          `- **Amended:** ${date} by DZ-1 — one`,
          `- **Landed:** ${landedLine}`,
          HEADER[4] ?? "",
        ],
        {
          [BRIEF]: [
            "## Session log",
            "",
            "### S1 — 2026-10-08 · PR #1 · merged 2026-10-09",
            "### S2 — 2026-10-14 · PR #2 · merged 2026-10-15",
            "",
          ].join("\n"),
          "docs/product/blocks/B02.md":
            "## Session log\n\n### S1 — 2026-10-01 · PR #3 · merged 2026-10-02\n",
        },
      );
    expect(amendedOn("2026-10-12", "in part · B01 — §D1")).toEqual([
      `${RECORD}:7: the Amended entry of 2026-10-12 is dated after B01's first merge on 2026-10-09: ADR 0010 D6 rewrites only an unbuilt record`,
    ]);
    expect(amendedOn("2026-10-05", "in part · B01 — §D1; B02 — §D1")).toEqual([
      `${RECORD}:7: the Amended entry of 2026-10-05 is dated after B02's first merge on 2026-10-02: ADR 0010 D6 rewrites only an unbuilt record`,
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

  test("a decision title checks its references without treating its definition as a plan citation", () => {
    expect(citations("### D3 — See §D1 and D1")).toEqual([]);
    expect(citations("### D3 — See §D9 and D9")).toEqual([
      `${RECORD}:11: §D9 has no "### D9" heading in this file`,
      `${RECORD}:11: D9 is not a plan decision of ${LOG} §1, whose plan table ends at D2`,
    ]);
  });

  test("ADR NNNN Dn resolves against that ADR's headings, in any doc and in AGENTS.md", () => {
    const middle = [2, 3, 4, 5, 6, 7, 8].map((number) => `### D${number} — A decision`).join("\n");
    expect(
      checkCitations(
        docsOf({
          [RECORD]: record(HEADER, middle),
          "docs/product/glossary.md": "See ADR 0001 D1 and ADR 0001 D1–D9.",
        }),
      ),
    ).toEqual([
      'docs/product/glossary.md:1: ADR 0001 D9 has no "### D9" heading in docs/adr/0001-a-claim.md',
    ]);
    expect(citations("See ADR 0001 D9.", "AGENTS.md")).toEqual([
      'AGENTS.md:1: ADR 0001 D9 has no "### D9" heading in docs/adr/0001-a-claim.md',
    ]);
  });

  test("a decision range resolves its middle headings as well as both ends", () => {
    const cite = { "README.md": "ADR 0001 D1–D3" };
    expect(
      checkCitations(docsOf({ ...cite, [RECORD]: record(HEADER, "### D2 — Two\n### D3 — Three") })),
    ).toEqual([]);
    expect(checkCitations(docsOf({ ...cite, [RECORD]: record(HEADER, "### D3 — Three") }))).toEqual(
      [`README.md:1: ADR 0001 D2 has no "### D2" heading in ${RECORD}`],
    );
  });

  test("a reversed or unsafe decision range reds without walking it", () => {
    for (const range of ["D3–D1", "D1–D9007199254740992"]) {
      expect(citations(`ADR 0001 ${range}`, "README.md")).toEqual([
        `README.md:1: ADR 0001 ${range} is not an ascending range of safe decision numbers`,
      ]);
    }
  });

  test("local decision ranges check every heading without becoming plan citations", () => {
    const complete = "### D2 — Two\n### D3 — Three";
    for (const range of ["§D1–D3", "§D1–§D3"]) {
      expect(
        checkCitations(
          docsOf({
            [RECORD]: record(HEADER, `See ${range}.\n### D3 — Three`),
            [LOG]: log([...ZERO_ROWS, THIRD_ZERO_ROW], SESSION_ROWS, "the plan table ends at `D3`"),
          }),
        ),
      ).toEqual([`${RECORD}:11: §D2 has no "### D2" heading in this file`]);
      expect(citations(`See ${range}.\n${complete}`)).toEqual([]);
    }
  });

  test("plan decision ranges check each interior row", () => {
    const scan = (zero: string[]) =>
      checkCitations(
        docsOf({
          [RECORD]: record(HEADER, "See D1–D3."),
          [LOG]: log(zero, SESSION_ROWS, "the plan table ends at `D3`"),
        }),
      );
    expect(scan([...ZERO_ROWS.slice(0, 1), THIRD_ZERO_ROW])).toEqual([
      `${RECORD}:11: D2 is not a plan decision of ${LOG} §1, whose plan table ends at D3`,
    ]);
    expect(scan([...ZERO_ROWS, THIRD_ZERO_ROW])).toEqual([]);
  });

  test("shorthand decision ranges refuse reversed or unsafe bounds", () => {
    for (const range of ["§D3–D1", "§D1–D9007199254740992", "D3–D1", "D1–D9007199254740992"]) {
      expect(citations(`See ${range}.`)).toEqual([
        `${RECORD}:11: ${range} is not an ascending range of safe decision numbers`,
      ]);
    }
  });

  test("a bare ADR NNNN with no file reds in REVIEW.md, README.md and .github/*.md, and a file outside the docs set is not read", () => {
    for (const path of ["REVIEW.md", "README.md", ".github/PULL_REQUEST_TEMPLATE.md"]) {
      expect(citations("See ADR 0099.", path)).toEqual([
        `${path}:1: ADR 0099 has no file in docs/adr`,
      ]);
    }
    expect(citations("See ADR 0099.", "tooling/notes.md")).toEqual([]);
    expect(citations("See ADR 0099.", ".github/workflows/notes.md")).toEqual([]);
  });

  test("a bare D<n> inside an ADR resolves against decision-log.md §1 up to its plan table's end", () => {
    expect(citations("### D3 — Three\n\nImplements D2, DZ-3 and ADR 0001 D3.")).toEqual([]);
    expect(citations("Implements D3.")).toEqual([
      `${RECORD}:11: D3 is not a plan decision of docs/product/decision-log.md §1, whose plan table ends at D2`,
    ]);
  });

  test("a bare D<n> outside the ADRs resolves against §1 too, and §Dn is read only inside an ADR", () => {
    expect(citations("Settled by D2.", BRIEF)).toEqual([]);
    expect(citations("Settled by D3.", BRIEF)).toEqual([
      `${BRIEF}:1: D3 is not a plan decision of docs/product/decision-log.md §1, whose plan table ends at D2`,
    ]);
    expect(citations("Settled by D3.", "AGENTS.md")).toEqual([
      `AGENTS.md:1: D3 is not a plan decision of docs/product/decision-log.md §1, whose plan table ends at D2`,
    ]);
    expect(citations("As ADR 0001's §D9 says.", BRIEF)).toEqual([]);
  });

  test("a bare D<n> past the plan table's end reds even when §1 has its DZ row", () => {
    const docs = docsOf({
      [RECORD]: record(HEADER, "Implements D3."),
      [LOG]: log([...ZERO_ROWS, THIRD_ZERO_ROW]),
    });
    expect(checkCitations(docs)).toEqual([
      `${RECORD}:11: D3 is not a plan decision of docs/product/decision-log.md §1, whose plan table ends at D2`,
    ]);
  });

  test("a bare D<n> up to the plan table's end with no §1 row reds", () => {
    const docs = docsOf({
      [RECORD]: record(HEADER, "Implements D2."),
      [LOG]: log([ZERO_ROWS[0] ?? ""], SESSION_ROWS),
    });
    expect(checkCitations(docs)).toEqual([
      `${RECORD}:11: D2 is not a plan decision of docs/product/decision-log.md §1, whose plan table ends at D2`,
    ]);
  });

  test("a decision log that does not say where the plan table ends reds", () => {
    expect(checkCitations(docsOf({ [LOG]: log(ZERO_ROWS, SESSION_ROWS, "no end") }))).toEqual([
      'docs/product/decision-log.md: §1 does not say "the plan table ends at `D<n>`"',
    ]);
  });

  test("a fenced plan boundary does not declare the plan table end", () => {
    const fenced = log(ZERO_ROWS, SESSION_ROWS, "\n```md\nthe plan table ends at `D2`\n```\n");
    expect(checkCitations(docsOf({ [LOG]: fenced }))).toEqual([
      'docs/product/decision-log.md: §1 does not say "the plan table ends at `D<n>`"',
    ]);
  });
});

describe("adr landed", () => {
  const MERGED = "## Session log\n\n### S1 — 2026-10-08 · PR #1 · merged 2026-10-09\n";
  const lands = (landedLine: string | null, brief = MERGED, status = HEADER[0] ?? "") =>
    checkLanded(
      docsOf({
        [RECORD]: record([
          status,
          ...HEADER.slice(1, 4),
          ...(landedLine === null ? [] : [`- **Landed:** ${landedLine}`]),
          HEADER[4] ?? "",
        ]),
        [BRIEF]: brief,
      }),
    );

  test("the real tree has no red line", () => {
    expect(checkLanded(tree.docs)).toEqual([]);
  });

  test("a Proposed record whose Lands block merged a session reds without a Landed clause for it", () => {
    expect(lands(null)).toEqual([
      `${RECORD}:3: lands B01, whose S1 merged on 2026-10-09, and no Landed clause names B01 (ADR 0010 D5)`,
    ]);
    expect(lands("in part · B02 — §D1 (B02/S1)")).toEqual([
      `${RECORD}:3: lands B01, whose S1 merged on 2026-10-09, and no Landed clause names B01 (ADR 0010 D5)`,
    ]);
    expect(lands("in part · B02 — §D1 (B02/S1); B01 — §D1 (B01/S1)")).toEqual([]);
  });

  test("a Lands block with no merged session, or an Accepted record, needs no Landed line", () => {
    expect(lands(null, "## Session log\n\n### S<n> — <date> · PR #<n> · merged <date>\n")).toEqual(
      [],
    );
    expect(lands(null, MERGED, "- **Status:** Accepted · B01")).toEqual([]);
  });

  test("only prose rows in Session log supply a merged session", () => {
    const row = "### S1 — 2026-10-08 · PR #1 · merged 2026-10-09\n";
    for (const brief of [
      `## Session log\n\n\`\`\`md\n${row}\`\`\`\n`,
      `## Goal\n${row}## Session log\n`,
      `## Session log\n\n## Notes\n${row}`,
    ]) {
      expect(lands(null, brief)).toEqual([]);
    }
    expect(lands(null, MERGED)).toEqual([
      `${RECORD}:3: lands B01, whose S1 merged on 2026-10-09, and no Landed clause names B01 (ADR 0010 D5)`,
    ]);
  });

  test("a none yet clause that names no session of its block reds", () => {
    expect(lands("none yet · B01 — B01/S1 laid the scaffold instead")).toEqual([]);
    expect(lands("none yet · B01 — the scaffold instead")).toEqual([
      `${RECORD}:7: the "none yet · B01" clause names no B01/S<n> it vouches for (ADR 0010 D5)`,
    ]);
  });
});

describe("decision-log", () => {
  const decisionLog = (zero = ZERO_ROWS, sessions = SESSION_ROWS) =>
    checkDecisionLog(docsOf({ [LOG]: log(zero, sessions) }), FILES);

  test("the real tree has no red line [control:C-log]", () => {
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

  test("DZ ids that do not open at DZ-1 red, and so does a table with no row", () => {
    expect(decisionLog([ZERO_ROWS[1] ?? ""])).toEqual([
      `${LOG}:9: DZ-2 follows the header: the ids skip DZ-1`,
    ]);
    expect(decisionLog([])).toEqual([`${LOG} §1: the table has no row`]);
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

  test("a §1 decider outside the header's four and a §6 decider that is neither a session nor the board red", () => {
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
      `${LOG}:17: DS-62's decider "owner" is not "session B<nn>/S<n>", "session S0 — <slug>" or "board", with an optional parenthesis`,
    ]);
    expect(
      decisionLog(ZERO_ROWS, [
        SESSION_ROWS[0] ?? "",
        "| DS-62 | Four | 2026-10-09 | session whenever | ADR 0001 | B01 |",
      ]),
    ).toEqual([
      `${LOG}:17: DS-62's decider "session whenever" is not "session B<nn>/S<n>", "session S0 — <slug>" or "board", with an optional parenthesis`,
    ]);
    expect(
      decisionLog(ZERO_ROWS, [
        SESSION_ROWS[0] ?? "",
        "| DS-62 | Four | 2026-10-09 | session B02/S1 (owner-delegated) | ADR 0001 | B02 |",
      ]),
    ).toEqual([]);
    expect(
      decisionLog(ZERO_ROWS, [
        SESSION_ROWS[0] ?? "",
        "| DS-62 | Four | 2026-10-12 | board (owner-delegated) | ADR 0001 | B07 |",
      ]),
    ).toEqual([]);
    expect(
      decisionLog(ZERO_ROWS, [
        SESSION_ROWS[0] ?? "",
        "| DS-62 | Four | 2026-10-12 | the board | ADR 0001 | B07 |",
      ]),
    ).toEqual([
      `${LOG}:17: DS-62's decider "the board" is not "session B<nn>/S<n>", "session S0 — <slug>" or "board", with an optional parenthesis`,
    ]);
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
  const MAP = "docs/product/domain/context-map.md";
  type BandRow = { band: string; context?: string; writer?: string };
  const programme = (rows: readonly BandRow[]) =>
    [
      "# Programme",
      "",
      "## 3. Coordination rules",
      "",
      "3. **Schema file ranges**.",
      "",
      "   | Band | Context | Tables | Writer |",
      "   |---|---|---|---|",
      ...rows.map(
        ({ band, context = "Ledger", writer = "B07 (A·W1)" }) =>
          `   | \`${band}\` | ${context} | rows | ${writer} |`,
      ),
      "",
      "4. **Router ranges.**",
      "",
    ].join("\n");
  const contextMap = (contexts: readonly string[], lanes: readonly string[]) =>
    [
      "# Context map",
      "",
      "## 1. The contexts",
      "",
      "| Context | `NN_` band |",
      "|---|---|",
      ...contexts,
      "",
      "## 6. Lane reservations (D39)",
      "",
      "| Lane | Schema bands written |",
      "|---|---|",
      ...lanes,
      "",
    ].join("\n");
  const listed = (bands: readonly string[]) => bands.map((band) => `\`${band}\``).join(", ");
  const ranges = (bands: string[], files: string[] = [`${SCHEMAS}/00_extensions.sql`]) =>
    checkLaneRanges(
      docsOf({
        [PROGRAMME]: programme(bands.map((band) => ({ band }))),
        [MAP]: contextMap(
          [`| **Ledger** (money) | ${listed(bands)} |`],
          [`| A | ${listed(bands)} |`],
        ),
      }),
      [...files],
    );
  const mirror = (
    rows: readonly BandRow[],
    contexts: readonly string[],
    lanes: readonly string[],
  ) =>
    checkLaneRanges(
      docsOf({ [PROGRAMME]: programme(rows), [MAP]: contextMap(contexts, lanes) }),
      [],
    );
  const SPLIT: readonly BandRow[] = [
    { band: "00–09", context: "Spine: Access · Platform", writer: "B02; spine PRs after W0" },
    { band: "10–89", context: "Ledger — core", writer: "B07 (A·W1); B11 (B·W1)" },
    { band: "90–99", context: "Reserved", writer: "spine only" },
  ];
  const ACCESS = "| **Access** | `00–09` · `90` |";
  const PLATFORM = "| **Platform** | `00–09` (`02_x`); `tax_rules` in `10–89` (B10) |";
  const LEDGER = "| **Ledger** | `10–89` |";
  const LANES = [
    "| spine | `00–09`, `90–99` |",
    "| A | `10–17` |",
    "| B | `18` (`import_presets`) |",
  ];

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

  test("context-map §1 and §6 that mirror §3 pass: Spine names two contexts, Reserved holds any, and a table hosted in another band is skipped", () => {
    expect(mirror(SPLIT, [ACCESS, PLATFORM, LEDGER], LANES)).toEqual([]);
  });

  test("a band whose Context cell names no context reds", () => {
    const rows = SPLIT.map((row) => (row.band === "10–89" ? { ...row, context: "" } : row));
    expect(mirror(rows, [ACCESS, PLATFORM, LEDGER], LANES)).toEqual([
      `${PROGRAMME}:10: the band \`10–89\` names no context`,
      `${MAP}:9: Ledger lists \`10–89\`, which programme.md §3 rule 3 gives to no band of Ledger`,
    ]);
  });

  test("a band §3 gives a context that its §1 cell does not list reds, and so does a band naming no §1 context", () => {
    expect(mirror(SPLIT, [ACCESS, PLATFORM, "| **Ledger** | `11–89` |"], LANES)).toEqual([
      `${MAP}:9: Ledger's \`NN_\` band does not list \`10–89\`, which programme.md §3 rule 3 gives it`,
    ]);
    expect(mirror(SPLIT, [ACCESS, LEDGER], LANES)).toEqual([
      `${PROGRAMME}:9: the band \`00–09\` names Platform, which is no context of ${MAP} §1`,
    ]);
  });

  test("a §1 band that §3 gives another context reds", () => {
    expect(mirror(SPLIT, [ACCESS, "| **Platform** | `00–09` · `10–89` |", LEDGER], LANES)).toEqual([
      `${MAP}:8: Platform lists \`10–89\`, which programme.md §3 rule 3 gives to no band of Platform`,
    ]);
  });

  test("a lane writing a band whose Writer does not name it reds", () => {
    const lanes = ["| spine | `00–09`, `90–99` |", "| A | `10–17` |", "| C | `20` |"];
    expect(mirror(SPLIT, [ACCESS, PLATFORM, LEDGER], lanes)).toEqual([
      `${MAP}:17: lane C writes \`20\`, and no band of programme.md §3 rule 3 that holds it names C as its Writer`,
    ]);
  });
});

const SESSIONS_DOC = "docs/product/sessions.md";
const B02 = "docs/product/blocks/B02.md";
const B22B = "docs/product/blocks/B22b.md";

type GlanceCells = { waveLane: string; estimate: string; dependsOn: string; unblocks: string };

function glance(cells: GlanceCells): string[] {
  return [
    "## At a glance",
    "",
    "| Issues | ADRs | Contexts | Wave · lane | Estimate | Depends on | Unblocks | Status |",
    "|---|---|---|---|---|---|---|---|",
    `| — | — | — | ${cells.waveLane} | ${cells.estimate} | ${cells.dependsOn} | ${cells.unblocks} | not started |`,
    "",
  ];
}

const INTRO = "**What:** a. **Why:** b. **How:** c.";
const SESSION_S1 = [
  "### S1 — One",
  "",
  "- **Scope:** s",
  "- **Files:** f",
  "- **Gate:** g",
  "- **Hand-off:** h",
  "- [x] 3a Service — x",
  "- [ ] 3b Service — y",
  "- [ ] 9 Tests — z",
  "- [ ] 12 Docs — w",
  "",
];

function fullBrief(cells: GlanceCells, session = SESSION_S1, intro = INTRO): string {
  return [
    "# B01 — One",
    "",
    intro,
    "",
    ...glance(cells),
    "## Goal",
    "",
    "A goal.",
    "",
    "## Contracts to honour",
    "",
    "| Contract | Rule |",
    "|---|---|",
    "| x | y |",
    "",
    "## Sessions",
    "",
    ...session,
    "## Open questions",
    "",
    "None.",
    "",
    "## Session log",
    "",
    "### S1 — 2026-10-08 · PR #1 · merged 2026-10-09",
    "",
  ].join("\n");
}

function stub(title: string, cells: GlanceCells, sessions: string[], contracts = false): string {
  return [
    title,
    "",
    INTRO,
    "",
    ...glance(cells),
    "## Goal",
    "",
    "A goal.",
    "",
    ...(contracts ? ["## Contracts to honour", "", "Settled.", ""] : []),
    "## Sessions",
    "",
    ...sessions.map((session) => `- **${session}** a session.`),
    "",
    "## Open questions",
    "",
    "- None.",
    "",
    "## Session log",
    "",
  ].join("\n");
}

const B01_CELLS: GlanceCells = {
  waveLane: "W0 · spine",
  estimate: "1 Sessions",
  dependsOn: "T2",
  unblocks: "B02 (the schema), B22b/S2b; M0",
};
const B02_CELLS: GlanceCells = {
  waveLane: "W1 · A (after B01)",
  estimate: "2 sessions",
  dependsOn: "B01 (scaffold)",
  unblocks: "—",
};
const B22B_CELLS: GlanceCells = {
  waveLane: "W1 · B",
  estimate: "2 sessions",
  dependsOn: "B01/S1 before S2b",
  unblocks: "—",
};
const LEDGER_ROWS = [
  "| [B01](./blocks/B01.md) | One | W0·spine | 1 | T2 | B02, B22b/S2b; M0 | merged |",
  "| [B02](./blocks/B02.md) | Two | W1·A | 2 | B01 | — | not started |",
  "| [B22b](./blocks/B22b.md) | Three | W1·B | 2 | B01/S1 before S2b | — | not started |",
];

function programmeDoc(rows = LEDGER_ROWS): string {
  return [
    "# Programme",
    "",
    "## 2. Waves × lanes",
    "",
    "| Wave | Window (forecast start → committed exit) | Exit |",
    "|---|---|---|",
    "| **W0 Spine** | 2026-10-12 → 2026-11-02 | M0 |",
    "| **W1 Ledger** | 2026-11-02 → 2026-11-25 | M1 |",
    "",
    "## 5. Block ledger",
    "",
    "| Block | Title | Wave·lane | Estimate (sessions) | Depends on | Unblocks | Status |",
    "|---|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

const SESSIONS_TEXT = [
  "# Sessions",
  "",
  "## 4. Step order inside a session",
  "",
  "| Step | What | Skill / command |",
  "|---|---|---|",
  "| 3 Service | Pure logic | — |",
  "| 9 Tests | pgTAP | — |",
  "| 12 Docs | log | — |",
  "",
].join("\n");

function world(changes: Record<string, string | null> = {}): Map<string, string> {
  const docs = new Map<string, string>([
    [PROGRAMME, programmeDoc()],
    [SESSIONS_DOC, SESSIONS_TEXT],
    [BRIEF, fullBrief(B01_CELLS)],
    [B02, stub("# B02 — Two", B02_CELLS, ["S1", "S2"])],
    [B22B, stub("# B22b — Three", B22B_CELLS, ["S1", "S2b"])],
  ]);
  for (const [path, text] of Object.entries(changes)) {
    if (text === null) docs.delete(path);
    else docs.set(path, text);
  }
  return docs;
}

function ledger(block: string, row: string): string {
  return programmeDoc(LEDGER_ROWS.map((line) => (line.startsWith(`| [${block}]`) ? row : line)));
}

const SIX_DAYS_BEFORE_W1 = "2026-10-23";

describe("briefs ↔ programme", () => {
  test("the real tree has no red line [control:C-mirror]", () => {
    expect(checkBriefsProgramme(tree.docs)).toEqual([]);
  });

  test("briefs that agree with §5 once parentheses are dropped pass, a lettered session counting as one", () => {
    expect(checkBriefsProgramme(world())).toEqual([]);
  });

  test("a Wave · lane that differs from §5 reds", () => {
    const docs = world({
      [B02]: stub("# B02 — Two", { ...B02_CELLS, waveLane: "W1 · C" }, ["S1", "S2"]),
    });
    expect(checkBriefsProgramme(docs)).toEqual([
      `${B02}:9: Wave · lane reads "W1·C" and §5 reads "W1·A" (parentheses dropped)`,
    ]);
  });

  test("an Estimate that differs from §5 reds", () => {
    const cells = { ...B02_CELLS, estimate: "3 sessions" };
    const docs = world({ [B02]: stub("# B02 — Two", cells, ["S1", "S2", "S3"]) });
    expect(checkBriefsProgramme(docs)).toEqual([`${B02}:9: Estimate reads "3" and §5 reads "2"`]);
  });

  test("an Estimate that is not <n> sessions reds", () => {
    const cells = { ...B02_CELLS, estimate: "two" };
    expect(
      checkBriefsProgramme(world({ [B02]: stub("# B02 — Two", cells, ["S1", "S2"]) })),
    ).toEqual([`${B02}:9: Estimate "two" is not "<n> sessions" or "≤<n> sessions"`]);
  });

  test("an estimate other than the count of the brief's sessions reds, and a cap reds only above it", () => {
    expect(
      checkBriefsProgramme(world({ [B02]: stub("# B02 — Two", B02_CELLS, ["S1", "S2", "S3"]) })),
    ).toEqual([
      `${B02}:9: Estimate reads "2" and the Sessions section lists 3 sessions (a lettered one counts as one)`,
    ]);
    const capped = (sessions: string[]) =>
      checkBriefsProgramme(
        world({
          [PROGRAMME]: ledger("B02", "| [B02](./blocks/B02.md) | Two | W1·A | ≤3 | B01 | — | x |"),
          [B02]: stub("# B02 — Two", { ...B02_CELLS, estimate: "≤3 sessions" }, sessions),
        }),
      );
    expect(capped(["S1", "S2"])).toEqual([]);
    expect(capped(["S1", "S2", "S3", "S4"])).toEqual([
      `${B02}:9: Estimate reads "≤3" and the Sessions section lists 4 sessions (a lettered one counts as one)`,
    ]);
  });

  test("a Depends on that differs from §5 reds", () => {
    const cells = { ...B02_CELLS, dependsOn: "B01, T5 (domains)" };
    expect(
      checkBriefsProgramme(world({ [B02]: stub("# B02 — Two", cells, ["S1", "S2"]) })),
    ).toEqual([`${B02}:9: Depends on reads "B01, T5" and §5 reads "B01" (parentheses dropped)`]);
  });

  test("a session-level Depends on form must name a session of the brief", () => {
    const docs = world({
      [PROGRAMME]: ledger(
        "B22b",
        "| [B22b](./blocks/B22b.md) | Three | W1·B | 2 | B01/S1 before S3 | — | not started |",
      ),
      [B22B]: stub("# B22b — Three", { ...B22B_CELLS, dependsOn: "B01/S1 before S3" }, [
        "S1",
        "S2b",
      ]),
    });
    expect(checkBriefsProgramme(docs)).toEqual([
      `${PROGRAMME}:16: §5 B22b Depends on: S3 is not a session of B22b`,
    ]);
  });

  test("the B<nn> for S<k> and T<n> for S<k> forms pass naming a session of the brief and red naming another", () => {
    const check = (dependsOn: string) =>
      checkBriefsProgramme(
        world({
          [PROGRAMME]: ledger(
            "B22b",
            `| [B22b](./blocks/B22b.md) | Three | W1·B | 2 | ${dependsOn} | — | not started |`,
          ),
          [B22B]: stub("# B22b — Three", { ...B22B_CELLS, dependsOn }, ["S1", "S2b"]),
        }),
      );
    const red = [`${PROGRAMME}:16: §5 B22b Depends on: S3 is not a session of B22b`];
    expect(check("B01 for S2b; T5 for S1")).toEqual([]);
    expect(check("B01 for S3")).toEqual(red);
    expect(check("T5 for S3")).toEqual(red);
  });

  test("a §5 row with no brief and a brief with no §5 row red", () => {
    const docs = world({
      [B02]: null,
      "docs/product/blocks/B03.md": stub("# B03 — Four", B02_CELLS, ["S1", "S2"]),
    });
    expect(checkBriefsProgramme(docs)).toEqual([
      `docs/product/blocks/B03.md:1: B03 has no row in ${PROGRAMME} §5`,
      `${PROGRAMME}:15: §5 lists B02, which has no brief docs/product/blocks/B02.md`,
    ]);
  });
});

describe("brief shape", () => {
  const shape = (changes: Record<string, string | null> = {}, today = SIX_DAYS_BEFORE_W1) =>
    checkBriefShape(world(changes), today);
  const windowRed = (path: string, days: number, today: string) =>
    `${path}:1: is a stub, and its wave W1 starts on 2026-11-02, ${days} working days after ${today}: the board expands a stub at least 5 working days before its wave (programme.md §2)`;

  test("the real tree's briefs have their shape [control:C-shape]", () => {
    expect(checkBriefShape(tree.docs, "2026-01-05")).toEqual([]);
  });

  test("no stub on the real tree is inside its wave's window today [control:W-live]", () => {
    expect(checkBriefShape(tree.docs, londonDate(Date.now()))).toEqual([]);
  });

  test("a full brief and stubs six working days before their wave pass [control:W-ahead]", () => {
    expect(shape()).toEqual([]);
  });

  test("a planted stub whose wave starts in 3 working days reds", () => {
    expect(shape({}, "2026-10-28")).toEqual([
      windowRed(B02, 3, "2026-10-28"),
      windowRed(B22B, 3, "2026-10-28"),
    ]);
  });

  test("a stub reds at 5 working days before its wave, the boundary [control:W-boundary]", () => {
    expect(shape({}, "2026-10-26")).toEqual([
      windowRed(B02, 5, "2026-10-26"),
      windowRed(B22B, 5, "2026-10-26"),
    ]);
  });

  test("a brief with Contracts but no ### S<n> session is a stub", () => {
    const docs = { [B02]: stub("# B02 — Two", B02_CELLS, ["S1", "S2"], true), [B22B]: null };
    expect(shape(docs)).toEqual([]);
    expect(shape(docs, "2026-10-28")).toEqual([windowRed(B02, 3, "2026-10-28")]);
  });

  test("a stub's wave with no §2 Window reds, and a post-M6 stub has no window to red", () => {
    const moved = (cell: string) => ({
      [PROGRAMME]: ledger(
        "B02",
        `| [B02](./blocks/B02.md) | Two | ${cell} | 2 | B01 | — | not started |`,
      ),
    });
    expect(shape(moved("W2·A"))).toEqual([`${B02}:1: W2 has no Window in ${PROGRAMME} §2`]);
    expect(shape(moved("post-M6·A"), "2026-10-28")).toEqual([windowRed(B22B, 3, "2026-10-28")]);
  });

  test("a stub with no Session log section reds", () => {
    const text = stub("# B02 — Two", B02_CELLS, ["S1", "S2"]).replace("## Session log\n", "");
    expect(shape({ [B02]: text })).toEqual([`${B02}:1: the stub has no "## Session log" section`]);
  });

  test("a full brief with no Open questions section reds", () => {
    const text = fullBrief(B01_CELLS).replace("## Open questions\n", "## Notes\n");
    expect(shape({ [BRIEF]: text })).toEqual([
      `${BRIEF}:1: the brief has no "## Open questions" section`,
    ]);
  });

  test("a section out of the contract's order reds", () => {
    const text = fullBrief(B01_CELLS)
      .replace("## Open questions\n\nNone.\n\n", "")
      .replace(
        "### S1 — 2026-10-08 · PR #1 · merged 2026-10-09\n",
        "x\n\n## Open questions\n\nNone.\n",
      );
    expect(shape({ [BRIEF]: text })).toEqual([
      `${BRIEF}:34: "## Session log" comes before "## Open questions"`,
    ]);
  });

  test("a brief without What, Why or How reds", () => {
    expect(
      shape({ [BRIEF]: fullBrief(B01_CELLS, SESSION_S1, "**What:** a. **How:** c.") }),
    ).toEqual([`${BRIEF}:1: the paragraph above the first section has no "**Why:**"`]);
  });

  test.each(["Scope", "Files", "Gate", "Hand-off"])(
    "a ### S<n> without its %s bullet reds",
    (bullet) => {
      const session = SESSION_S1.filter((line) => !line.startsWith(`- **${bullet}:**`));
      expect(shape({ [BRIEF]: fullBrief(B01_CELLS, session) })).toEqual([
        `${BRIEF}:23: S1 has no "- **${bullet}:**" bullet`,
      ]);
    },
  );

  test("a required Session bullet inside a fenced example does not supply its structure", () => {
    const session = SESSION_S1.flatMap((line) =>
      line.startsWith("- **Scope:**") ? ["```md", line, "```"] : [line],
    );
    expect(shape({ [BRIEF]: fullBrief(B01_CELLS, session) })).toEqual([
      `${BRIEF}:23: S1 has no "- **Scope:**" bullet`,
    ]);
  });

  test("checkpoint steps inside a fenced example do not supply a Session checklist", () => {
    const session = SESSION_S1.flatMap((line) =>
      line.startsWith("- [") ? ["```md", line, "```"] : [line],
    );
    expect(shape({ [BRIEF]: fullBrief(B01_CELLS, session) })).toEqual([
      `${BRIEF}:23: S1 has no checkbox step`,
    ]);
  });

  test("an intro label inside a fenced example does not supply the brief's purpose", () => {
    const intro = "**What:** a. **How:** c.\n\n```md\n**Why:** example.\n```";
    expect(shape({ [BRIEF]: fullBrief(B01_CELLS, SESSION_S1, intro) })).toEqual([
      `${BRIEF}:1: the paragraph above the first section has no "**Why:**"`,
    ]);
  });

  test("checkbox steps out of sessions.md §4's order red, and so does a repeated step", () => {
    const session = [...SESSION_S1.slice(0, 6), "- [ ] 9 Tests — z", "- [x] 3a Service — x", ""];
    expect(shape({ [BRIEF]: fullBrief(B01_CELLS, session) })).toEqual([
      `${BRIEF}:30: step 3a follows step 9: ${SESSIONS_DOC} §4 orders the steps 1 to 12`,
    ]);
    const repeated = [...SESSION_S1.slice(0, 7), "- [ ] 3a Service — x", ...SESSION_S1.slice(7)];
    expect(shape({ [BRIEF]: fullBrief(B01_CELLS, repeated) })).toEqual([
      `${BRIEF}:30: step 3a follows step 3a: ${SESSIONS_DOC} §4 orders the steps 1 to 12`,
    ]);
  });

  test("a step that sessions.md §4 names otherwise reds", () => {
    const session = SESSION_S1.map((line) => line.replace("9 Tests", "9 Test"));
    expect(shape({ [BRIEF]: fullBrief(B01_CELLS, session) })).toEqual([
      `${BRIEF}:31: step 9 is called "Test", and ${SESSIONS_DOC} §4 calls step 9 "Tests"`,
    ]);
  });

  test("a colon separates a checkpoint name from its detail", () => {
    const session = SESSION_S1.map((line) =>
      line.startsWith("- [") ? line.replace(" — ", ": ") : line,
    );
    expect(shape({ [BRIEF]: fullBrief(B01_CELLS, session) })).toEqual([]);
  });

  test("a checkbox that opens with no step number of sessions.md §4 reds", () => {
    const session = SESSION_S1.map((line) => line.replace("12 Docs", "Docs"));
    expect(shape({ [BRIEF]: fullBrief(B01_CELLS, session) })).toEqual([
      `${BRIEF}:32: the step "Docs — w" opens with no step number of ${SESSIONS_DOC} §4`,
    ]);
  });

  test("a session with no checkbox step reds", () => {
    const session = SESSION_S1.filter((line) => !line.startsWith("- ["));
    expect(shape({ [BRIEF]: fullBrief(B01_CELLS, session) })).toEqual([
      `${BRIEF}:23: S1 has no checkbox step`,
    ]);
  });
});

describe("deps-symmetry", () => {
  const symmetry = (changes: Record<string, string | null>) => checkDepsSymmetry(world(changes));

  test("the real tree has no red line [control:C-inverse]", () => {
    expect(checkDepsSymmetry(tree.docs)).toEqual([]);
  });

  test("registered task targets retain the same two-sided mirror check", () => {
    const row =
      "| [B01](./blocks/B01.md) | One | W0·spine | 1 | T2 | B02, B22b/S2b; M0, T40 | merged |";
    const programme = `${ledger("B01", row)}\n## 6. Ticket catalogue\n\n| T (task) | T40 (#381) |\n`;
    const brief = fullBrief({ ...B01_CELLS, unblocks: "B02, B22b/S2b; M0, T40" });
    expect(symmetry({ [PROGRAMME]: programme, [BRIEF]: brief })).toEqual([]);
    expect(symmetry({ [PROGRAMME]: programme })).toEqual([
      `${BRIEF}:9: §5's Unblocks lists "T40", and the brief's does not`,
    ]);
  });

  test("Unblocks that equal the inverse of Depends on pass, B01/S1 before S2b asking for B22b/S2b", () => {
    expect(symmetry({})).toEqual([]);
  });

  test.each([
    { dependsOn: "B01, B02/S1 before S2b", gates: ["S2b"] },
    { dependsOn: "B01, B02/S1 before S1, S2b", gates: ["S1", "S2b"] },
  ])(
    "shared dependency qualifiers and session lists use the scheduled edges: $dependsOn [control:B03-inverse]",
    ({ dependsOn, gates }) => {
      const entries = gates.map((gate) => `B22b/${gate}`).join(", ");
      const first = `B02, ${entries}; M0`;
      const rows = LEDGER_ROWS.map((row) => {
        if (row.startsWith("| [B01]")) return row.replace("B02, B22b/S2b; M0", first);
        if (row.startsWith("| [B02]")) return row.replace("| — |", `| ${entries} |`);
        return row.replace("B01/S1 before S2b", dependsOn);
      });
      expect(
        symmetry({
          [PROGRAMME]: programmeDoc(rows),
          [BRIEF]: fullBrief({ ...B01_CELLS, unblocks: first }),
          [B02]: stub("# B02 — Two", { ...B02_CELLS, unblocks: entries }, ["S1", "S2"]),
          [B22B]: stub("# B22b — Three", { ...B22B_CELLS, dependsOn }, ["S1", "S2b"]),
        }),
      ).toEqual([]);
    },
  );

  test("a planted one-sided Unblocks edge reds", () => {
    const row = "| [B02](./blocks/B02.md) | Two | W1·A | 2 | B01 | B22b | not started |";
    expect(symmetry({ [PROGRAMME]: ledger("B02", row) })).toEqual([
      `${PROGRAMME}:15: §5 B02's Unblocks lists B22b, and B22b's Depends on does not name B02`,
    ]);
  });

  test("a Depends on edge that Unblocks leaves out reds, once in §5 and once in the brief", () => {
    const row = "| [B01](./blocks/B01.md) | One | W0·spine | 1 | T2 | B22b/S2b; M0 | merged |";
    const brief = fullBrief({ ...B01_CELLS, unblocks: "B22b/S2b; M0" });
    expect(symmetry({ [PROGRAMME]: ledger("B01", row), [BRIEF]: brief })).toEqual([
      `${PROGRAMME}:14: B02's Depends on names B01, and §5 B01's Unblocks does not list B02`,
      `${BRIEF}:9: B02's Depends on names B01, and the brief's Unblocks does not list B02`,
    ]);
  });

  test("an edge a qualifier narrows is listed with its session, not as the block", () => {
    const row = "| [B01](./blocks/B01.md) | One | W0·spine | 1 | T2 | B02, B22b; M0 | merged |";
    expect(symmetry({ [PROGRAMME]: ledger("B01", row) })).toEqual([
      `${PROGRAMME}:14: §5 B01's Unblocks lists B22b, and B22b's Depends on does not name B01`,
      `${PROGRAMME}:14: B22b's Depends on names B01 for S2b, and §5 B01's Unblocks does not list B22b/S2b`,
    ]);
  });

  test("a milestone or prototype ticket on one side only reds, whichever side lists it", () => {
    const brief = (unblocks: string) => fullBrief({ ...B01_CELLS, unblocks });
    expect(symmetry({ [BRIEF]: brief("B02, B22b/S2b") })).toEqual([
      `${BRIEF}:9: §5's Unblocks lists "M0", and the brief's does not`,
    ]);
    expect(symmetry({ [BRIEF]: brief("B02, B22b/S2b; M0, P9") })).toEqual([
      `${BRIEF}:9: the brief's Unblocks lists "P9", and §5's does not`,
    ]);
  });

  test.each(["the Test start", "B02 S1", "T9"])(
    "an entry that is no block, session, milestone or prototype ticket reds on both sides: %s",
    (entry) => {
      const row = `| [B01](./blocks/B01.md) | One | W0·spine | 1 | T2 | B02, B22b/S2b; M0, ${entry} | merged |`;
      const brief = fullBrief({ ...B01_CELLS, unblocks: `B02, B22b/S2b; M0, ${entry}` });
      const sentence = `Unblocks lists "${entry}", which is no block, B<nn>/S<m>, milestone or prototype ticket`;
      expect(symmetry({ [PROGRAMME]: ledger("B01", row), [BRIEF]: brief })).toEqual([
        `${PROGRAMME}:14: §5 B01's ${sentence}`,
        `${BRIEF}:9: the brief's ${sentence}`,
      ]);
    },
  );
});

const NOTES = "docs/product/notes.md";
const PAGE = "apps/dashboard/src/app/notes.tsx";
const RULES = parseRules(tree.docs.get(GLOSSARY) ?? "");

function words(changes: Record<string, string>, glossary = tree.docs.get(GLOSSARY) ?? "") {
  return checkForbiddenWords(new Map([[GLOSSARY, glossary], ...Object.entries(changes)]));
}

function ruleOf(word: string, rules: readonly Rule[] = RULES): Rule {
  const rule = rules.find((candidate) => candidate.words.some((one) => one.text === word));
  if (rule === undefined) throw new Error(`no row of the glossary table forbids ${word}`);
  return rule;
}

function forbidden(path: string, line: number, hit: string, word = hit.toLowerCase()): string {
  const rule = ruleOf(word);
  return `${path}:${line}: "${hit}" is forbidden in ${rule.scope} (${GLOSSARY}:${rule.line}): write ${rule.instead}`;
}

function rowOf(text: string, start: string): number {
  return text.split("\n").findIndex((line) => line.startsWith(start)) + 1;
}

describe("forbidden-words", () => {
  test("the real tree has no red line", () => {
    expect(checkForbiddenWords(new Map([...tree.docs, ...readTexts(tree.files, isCopy)]))).toEqual(
      [],
    );
  });

  test("[control:S612-RULE-SPLIT] the glossary table reads as its 25 rows, and the team, internal, excluded and Item rows with their words, case, scope and exemptions", () => {
    const glossary = tree.docs.get(GLOSSARY) ?? "";
    expect(RULES.length).toBe(25);
    expect(RULES[0]).toEqual({
      line: rowOf(glossary, "| `team`"),
      words: [
        { text: "team", caseSensitive: false },
        { text: "teams", caseSensitive: false },
        { text: "team_id", caseSensitive: false },
      ],
      instead: "Space, `spaces`, `space_id`",
      scope: "all",
      exempt: [],
    });
    expect(ruleOf("Item")).toEqual({
      line: rowOf(glossary, "| `Item`"),
      words: [
        { text: "Item", caseSensitive: true },
        { text: "requisition", caseSensitive: false },
        { text: "bank link", caseSensitive: false },
      ],
      instead: "Connection",
      scope: "all",
      exempt: ["packages/banking/src/providers/**", "ADR 0008"],
    });
    expect(ruleOf("internal")).toEqual({
      line: rowOf(glossary, "| `internal`"),
      words: [
        { text: "internal", caseSensitive: false },
        { text: "internal transfer", caseSensitive: false },
      ],
      instead: "Transfer, `kind=transfer`",
      scope: "all",
      exempt: [],
    });
    expect(ruleOf("excluded")).toEqual({
      line: rowOf(glossary, "| `excluded`"),
      words: [{ text: "excluded", caseSensitive: false }],
      instead: "Transfer, `kind=transfer`",
      scope: "all",
      exempt: ["packages/i18n/messages/en-GB/status/a.json"],
    });
  });

  test("[control:S612-STATUS-A-EXCLUDED] Lane A status catalogue may hold Excluded", () => {
    expect(
      words({
        "packages/i18n/messages/en-GB/status/a.json": '{ "chip": "Excluded" }\n',
      }),
    ).toEqual([]);
  });

  test.each([
    "packages/i18n/messages/en-GB/ledger.json",
    "packages/i18n/messages/en-GB/status/b.json",
    "packages/i18n/messages/en-GB/status/c.json",
    "packages/i18n/messages/en-GB/status/spine.json",
    "packages/i18n/messages/en-GB/common/a.json",
  ])("[control:S612-LEDGER-EXCLUDED] another UI catalogue with Excluded reds: %s", (catalogue) => {
    expect(words({ [catalogue]: '{ "chip": "Excluded" }\n' })).toEqual([
      forbidden(catalogue, 1, "Excluded"),
    ]);
  });

  test("[control:S612-DOCS-EXCLUDED] a docs file with excluded reds", () => {
    expect(words({ [NOTES]: "an excluded row\n" })).toEqual([forbidden(NOTES, 1, "excluded")]);
  });

  test("[control:S612-STATUS-A-INTERNAL] Lane A status catalogue with internal still reds", () => {
    const catalogue = "packages/i18n/messages/en-GB/status/a.json";
    expect(words({ [catalogue]: '{ "chip": "internal" }\n' })).toEqual([
      forbidden(catalogue, 1, "internal"),
    ]);
  });

  test.each(RULES.map((rule) => [rule.line, rule.scope, rule] as const))(
    "each word of the row on glossary line %d reds in %s and passes outside it",
    (_, scope, rule) => {
      const lines = rule.words.map((word) => `a ${word.text} here`);
      const page = `export const notes = [\n${lines.map((line) => `  "${line}",`).join("\n")}\n];\n`;
      const found = words({ [NOTES]: `${lines.join("\n")}\n`, [PAGE]: page });
      const surfaces = [
        { path: NOTES, first: 1, applies: scope !== "ui" },
        { path: PAGE, first: 2, applies: scope !== "docs" },
      ];
      for (const { path, first, applies } of surfaces) {
        const own = found.filter((line) => line.startsWith(`${path}:`));
        if (!applies) {
          expect(own.filter((line) => line.includes(`(${GLOSSARY}:${rule.line})`))).toEqual([]);
          continue;
        }
        rule.words.forEach((word, index) => {
          expect(own).toContain(forbidden(path, first + index, word.text, word.text));
        });
      }
    },
  );

  test("a clean document passes, so each control reds for its own word", () => {
    expect(words({ [NOTES]: "A Space holds Transactions.\n" })).toEqual([]);
  });

  test("a fenced block and a code span are skipped", () => {
    expect(words({ [NOTES]: "```\nentry\n```\n\nWrite `entry` here.\n" })).toEqual([]);
  });

  test("words match in any case, except the case-sensitive Item", () => {
    expect(words({ [NOTES]: "ENTRY and Posting\nan item\nan Item\n" })).toEqual([
      forbidden(NOTES, 1, "ENTRY"),
      forbidden(NOTES, 1, "Posting"),
      forbidden(NOTES, 3, "Item", "Item"),
    ]);
  });

  test("a forbidden word matches only as a whole word", () => {
    expect(words({ [NOTES]: "teammate, steam, entryway, team_ids and postings\n" })).toEqual([]);
  });

  test("a two-word phrase across a line break reds once, at its first line", () => {
    expect(words({ [NOTES]: "a standing\norder here\n" })).toEqual([
      forbidden(NOTES, 1, "standing order"),
    ]);
  });

  test("docs is docs/** with docs/agents/, AGENTS.md, REVIEW.md, README.md and a top-level .github/*.md, and no other file", () => {
    const docs = [
      "AGENTS.md",
      "REVIEW.md",
      "README.md",
      ".github/PULL_REQUEST_TEMPLATE.md",
      "docs/agents/issue-tracker.md",
    ];
    const others = [
      ".github/workflows/notes.md",
      "packages/db/README.md",
      "NOTICE.md",
      "docs/product/notes.txt",
    ];
    const planted = Object.fromEntries([...docs, ...others].map((path) => [path, "a dupe\n"]));
    expect(words(planted)).toEqual(
      docs.sort((a, b) => a.localeCompare(b)).map((path) => forbidden(path, 1, "dupe")),
    );
  });

  test("ui is the code and .md/.mdx copy under the six ui roots and the catalogues' JSON", () => {
    const roots = ["apps/dashboard", "apps/website", "apps/docs", "packages/ui", "packages/email"];
    const ui = [
      ...roots.map((root) => `${root}/src/copy.ts`),
      "packages/cli/src/copy.mjs",
      "apps/docs/content/guide.mdx",
      "apps/website/content/about.md",
      "packages/i18n/messages/en-GB/app.json",
    ];
    const others = [
      "apps/api/src/copy.ts",
      "packages/db/src/copy.ts",
      "apps/dashboard/data.json",
      "packages/i18n/messages/README.md",
    ];
    const text = (path: string) => {
      if (/\.mdx?$/.test(path)) return "a wealth\n";
      return path.endsWith(".json") ? '{ "a": "a wealth" }\n' : 'export const a = "a wealth";\n';
    };
    const planted = Object.fromEntries([...ui, ...others].map((path) => [path, text(path)]));
    expect(words(planted)).toEqual(
      ui.sort((a, b) => a.localeCompare(b)).map((path) => forbidden(path, 1, "wealth")),
    );
  });

  test("keys, module sources, TypeScript literal types and directives are not copy", () => {
    const page = [
      '"use wealth";',
      'export * from "./wealth";',
      'export { a } from "./wealth";',
      'import x = require("./wealth");',
      'const lazy = import("./wealth");',
      'type Mode = "wealth" | import("./wealth").Mode;',
      'interface Row { "wealth": string }',
      'const row = { "wealth": 1 };',
      'class Card { "wealth" = 1; "pot"() {} }',
      "",
    ].join("\n");
    expect(words({ [PAGE]: page })).toEqual([]);
  });

  test("ui copy is JSX text, string and template literals and catalogue values, never names, comments, import sources or keys", () => {
    const page = [
      'import bot from "./bot";',
      "// a bot comment",
      "const wealth = 1;",
      "export default function Page() {",
      `  return <p title="the bot">a pot of {\`a cap \${wealth}\`}</p>;`,
      "}",
      "",
    ].join("\n");
    const catalogue = "packages/i18n/messages/en-GB/app.json";
    expect(words({ [PAGE]: page, [catalogue]: '{ "bot": "the copilot" }\n' })).toEqual([
      forbidden(PAGE, 5, "bot"),
      forbidden(PAGE, 5, "pot"),
      forbidden(PAGE, 5, "cap"),
      forbidden(catalogue, 1, "copilot"),
    ]);
  });

  test("a ui file that does not parse reds", () => {
    expect(words({ [PAGE]: "export const = ;\n" })).toEqual([
      `${PAGE}:1: does not parse, so its copy cannot be read for forbidden words`,
    ]);
  });

  test("slot metadata and component names in source fixtures are not copy, but fixture text remains copy", () => {
    const page = 'const A = () => <span data-slot="label" aria-label="member">wealth</span>;\n';
    expect(words({ [PAGE]: page })).toEqual([
      forbidden(PAGE, 1, "member"),
      forbidden(PAGE, 1, "wealth"),
    ]);
    const fixture = 'const example = `const A = () => <Item data-slot="label">member</Item>;`;\n';
    expect(words({ [PAGE]: fixture })).toEqual([forbidden(PAGE, 1, "member")]);
  });

  test("the glossary's own section and its Aliases to avoid column are exempt, and its other columns are not", () => {
    const glossary = (tree.docs.get(GLOSSARY) ?? "")
      .replace(
        "## Forbidden words",
        '## Extra\n\n| Term | Identifier | Meaning | Aliases to avoid |\n|---|---|---|---|\n| **X** | `x` | a posting | "entry" |\n\n## Forbidden words',
      )
      .replace(
        "(`docs:check` grep)\n",
        "(`docs:check` grep)\n\nA dupe and an entry are named here.\n",
      );
    const rule = ruleOf("posting", parseRules(glossary));
    expect(checkForbiddenWords(new Map([[GLOSSARY, glossary]]))).toEqual([
      `${GLOSSARY}:${rowOf(glossary, "| **X**")}: "posting" is forbidden in docs (${GLOSSARY}:${rule.line}): write ${rule.instead}`,
    ]);
  });

  test("ADR 0001 and ADR 0002 are exempt, and ADR 0008 only from the Item row", () => {
    expect(
      words({
        "docs/adr/0001-a.md": "a dupe\n",
        "docs/adr/0002-b.md": "a dupe\n",
        "docs/adr/0008-c.md": "an Item and a dupe\n",
      }),
    ).toEqual([forbidden("docs/adr/0008-c.md", 1, "dupe")]);
  });

  test("a brief writing the tenant alias outside a code span reds", () => {
    const brief = "docs/product/blocks/B99.md";
    expect(words({ [brief]: "The team page.\n\nThe `team_id` column.\n" })).toEqual([
      forbidden(brief, 1, "team"),
    ]);
  });

  test("a Forbidden or Scope cell the leg cannot read reds", () => {
    const glossary = tree.docs.get(GLOSSARY) ?? "";
    const row = "| `dupe` | Duplicate candidate | all |";
    const line = rowOf(glossary, row);
    expect(words({}, glossary.replace(row, "| dupe | Duplicate candidate | all |"))).toEqual([
      `${GLOSSARY}:${line}: cannot read the Forbidden cell "dupe"`,
    ]);
    expect(
      words({}, glossary.replace(row, "| `dupe` | Duplicate candidate | everywhere |")),
    ).toEqual([`${GLOSSARY}:${line}: the Scope "everywhere" is not ui, docs or all`]);
  });

  const CLEAN_TREE: Record<string, string> = {
    "apps/api/src/spaces.ts":
      "export function spaceIds(spaceId: string): string[] {\n  return [spaceId];\n}\n",
    "packages/db/src/index.ts": 'export const tenantColumn = "space_id";\n',
    "tooling/check.ts": 'export const scopes = ["apps", "packages", "tooling"];\n',
  };

  function utf16(text: string, order: "le" | "be"): Uint8Array {
    const bytes = Buffer.from(`\uFEFF${text}`, "utf16le");
    return order === "le" ? bytes : bytes.swap16();
  }

  function scanPlanted(
    files: Record<string, string | Uint8Array> = {},
    links: Record<string, string> = {},
  ): string[] {
    const dir = mkdtempSync(join(tmpdir(), "sumdoor-tenant-alias-"));
    try {
      for (const [path, content] of Object.entries({ ...CLEAN_TREE, ...files })) {
        const file = join(dir, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, content);
      }
      for (const [path, target] of Object.entries(links)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        symlinkSync(target, join(dir, path));
      }
      git(dir, ["init", "-q"]);
      // Only the tree's own .gitignore counts, never the machine's global excludes file (which may
      // hide node_modules/ or *.log), so each skip control is exercised here as it is on CI.
      git(dir, ["config", "core.excludesFile", "/dev/null"]);
      return scanTenantAlias(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  describe("tenant alias on the real tree", () => {
    test("apps/, packages/ and tooling/ hold no tenant alias", () => {
      expect(scanTenantAlias(REPO_ROOT)).toEqual([]);
    });

    test("the scan reads the tree, not an empty listing", () => {
      const files = listScannedFiles(REPO_ROOT);

      expect(files).toContain("apps/api/package.json");
      expect(files).toContain("tooling/package.json");
      expect(files.some((file) => file.startsWith("packages/"))).toBe(true);
      for (const file of SELF) expect(files).not.toContain(file);
      expect(files.filter(skipped)).toEqual([]);
    });
  });

  describe("tenant alias, words", () => {
    test.each([
      ["const teamId = spaceId;", "teamId"],
      ["select team_id from spaces", "team_id"],
      ["const teams = [];", "teams"],
      ["<h1>Team</h1>", "Team"],
      ["const TEAMS = 2;", "TEAMS"],
      ["const TEAMID = 1;", "TEAMID"],
      ["const TEAMIDS = [];", "TEAMIDS"],
      ["const TEAMiD = 1;", "TEAMiD"],
      ["const x_TEAMiD = 1;", "x_TEAMiD"],
      ["type T = { teamName: string };", "teamName"],
      ["create table team_members ();", "team_members"],
      ["export function TeamSettings() {}", "TeamSettings"],
      ["const spaceTeam = 1;", "spaceTeam"],
      ["const HTTPTeamIDs = [];", "HTTPTeamIDs"],
      ['<div className="team-card" />', "team-card"],
      ['href="/settings/team"', "team"],
      ['toast("Your team is ready")', "team"],
      ['const s = "first line\\nteam";', "nteam"],
      ["// see the team page", "team"],
      ["process.env.MY_TURBO_TEAM_X", "MY_TURBO_TEAM_X"],
      ["process.env.TURBO_TEAMS", "TURBO_TEAMS"],
      ["Apple Team IDs", "Team"],
    ])("%p holds an alias", (line, match) => {
      expect(findAliases(line)).toEqual([{ line: 1, match }]);
    });

    test.each([
      ["const steam = 1;"],
      ["a teammate is a person"],
      ["Steamboat"],
      ["teamwork"],
      ["esteem"],
      ["process.env.TURBO_TEAM"],
      ['title: "Apple Team ID"'],
      ["export const spaceId = 1;"],
    ])("%p holds none", (line) => {
      expect(findAliases(line)).toEqual([]);
    });

    test("an allow-listed name on a line does not hide an alias beside it", () => {
      expect(findAliases("const a = process.env.TURBO_TEAM ?? teamId;")).toEqual([
        { line: 1, match: "teamId" },
      ]);
    });

    test("line numbers are 1-based", () => {
      expect(findAliases("export {};\n\nconst teams = [];\n")).toEqual([
        { line: 3, match: "teams" },
      ]);
    });
  });

  describe("tenant alias, planted controls", () => {
    test("a symlink under apps/ is scanned through to its target, under the link's path", () => {
      expect(
        scanPlanted(
          { "shared.ts": "export const team_id = 1;\n" },
          { "apps/api/src/shared.ts": "../../../shared.ts" },
        ),
      ).toEqual(["apps/api/src/shared.ts:1: team_id"]);
    });

    test("a symlink is skipped or read by its own extension, never its target's", () => {
      expect(
        scanPlanted(
          {
            "lib/blob.bin": "export const teamId = 1;\n",
            "lib/logo.ts": "export const teamId = 2;\n",
          },
          {
            "apps/api/src/shared.ts": "../../../lib/blob.bin",
            "apps/dashboard/public/logo.png": "../../../lib/logo.ts",
          },
        ),
      ).toEqual(["apps/api/src/shared.ts:1: teamId"]);
    });

    test("a symlink whose target path holds an alias reports it", () => {
      expect(
        scanPlanted(
          { "lib/team/clean.ts": "export {};\n" },
          { "apps/api/src/clean.ts": "../../../lib/team/clean.ts" },
        ),
      ).toEqual(["apps/api/src/clean.ts: team (link target)"]);
    });

    test("a symlink that dangles, leaves the repository or names a directory fails, naming it", () => {
      const outside = mkdtempSync(join(tmpdir(), "sumdoor-tenant-alias-outside-"));
      try {
        writeFileSync(join(outside, "shared.ts"), "export {};\n");
        for (const target of [join(outside, "shared.ts"), "../missing.ts", "../../../lib"]) {
          expect(
            scanPlanted({ "lib/clean.ts": "export {};\n" }, { "apps/api/src/linked.ts": target }),
          ).toEqual([
            `apps/api/src/linked.ts: a symlink to ${target}, not a regular file inside the repository, so it cannot be scanned`,
          ]);
        }
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });

    test("the clean planted tree passes, so each control reds for its own reason", () => {
      expect(scanPlanted()).toEqual([]);
    });

    test("`teamId` in a file under apps/ fails", () => {
      expect(
        scanPlanted({
          "apps/api/src/spaces.ts": "export const spaceId = 1;\nexport const teamId = spaceId;\n",
        }),
      ).toEqual(["apps/api/src/spaces.ts:2: teamId"]);
    });

    test("`TURBO_TEAM` and Apple's `Team ID` pass", () => {
      expect(
        scanPlanted({
          "apps/api/src/env.ts": "export const cache = process.env.TURBO_TEAM;\n",
          "packages/auth/README.md": "Find the Team ID in the Apple developer account.\n",
        }),
      ).toEqual([]);
    });

    test("a directory named team/ fails once, however many files it holds", () => {
      expect(
        scanPlanted({
          "apps/dashboard/src/app/team/page.tsx": "export default function Page() {}\n",
          "apps/dashboard/src/app/team/layout.tsx": "export default function Layout() {}\n",
        }),
      ).toEqual(["apps/dashboard/src/app/team/: team (directory name)"]);
    });

    test("a file named after the alias fails", () => {
      expect(
        scanPlanted({ "packages/ui/src/TeamCard.tsx": "export function Card() {}\n" }),
      ).toEqual(["packages/ui/src/TeamCard.tsx: TeamCard (file name)"]);
    });

    test("packages/ and tooling/ are scanned as well as apps/", () => {
      expect(
        scanPlanted({
          "packages/db/src/index.ts": 'export const column = "team_id";\n',
          "tooling/check.ts": "// TeamSettings\n",
        }),
      ).toEqual(["packages/db/src/index.ts:1: team_id", "tooling/check.ts:1: TeamSettings"]);
    });

    test("files outside apps/, packages/ and tooling/ are left to the docs prose scan", () => {
      expect(
        scanPlanted({ "docs/notes.md": "team\n", "turbo.json": '{ "team": true }\n' }),
      ).toEqual([]);
    });

    test("installed, built, ignored, lockfile and binary files are skipped", () => {
      const team = new TextEncoder().encode("team");
      expect(
        scanPlanted({
          ".gitignore": "*.local\n",
          "apps/api/node_modules/team/index.js": "module.exports = team;\n",
          "apps/dashboard/.next/server/team.js": "team\n",
          "apps/api/.turbo/turbo-build.log": "team\n",
          "packages/db/dist/team.js": "team\n",
          "apps/api/notes.local": "team\n",
          "apps/api/bun.lock": "team\n",
          "apps/dashboard/public/logo.png": new Uint8Array([0x89, 0x50, 0x00, ...team]),
          "apps/dashboard/public/blob.bin": new Uint8Array([0x00, ...team]),
        }),
      ).toEqual([]);
    });

    test("a NUL byte does not make a source file binary: `teamId` after one fails", () => {
      expect(
        scanPlanted({ "apps/api/src/nul.ts": "// a stray\u0000 byte\nexport const teamId = 1;\n" }),
      ).toEqual(["apps/api/src/nul.ts:2: teamId"]);
    });

    test("a file is decoded as tsc decodes it: `teamId` in UTF-16 (either byte order) or after a UTF-8 BOM fails", () => {
      const text = "// UTF-16\nexport const teamId = 1;\n";
      expect(
        scanPlanted({
          "apps/api/src/utf16le.ts": utf16(text, "le"),
          "apps/api/src/utf16be.ts": utf16(text, "be"),
          "apps/api/src/utf8bom.ts": "\uFEFFexport const teamId = 1;\n",
        }),
      ).toEqual([
        "apps/api/src/utf16be.ts:2: teamId",
        "apps/api/src/utf16le.ts:2: teamId",
        "apps/api/src/utf8bom.ts:1: teamId",
      ]);
    });

    test("the files that spell the aliases and the fixtures are skipped", () => {
      expect(
        scanPlanted({
          ...Object.fromEntries(SELF.map((file) => [file, "const teamId = 1;\n"])),
          [`${FIXTURES}planted.ts`]: "const teamId = 1;\n",
        }),
      ).toEqual([]);
    });
  });
});

describe("events-are-catalogued", () => {
  const realInput = readEventsCataloguedInput(REPO_ROOT, tree);

  function withPlanted(overrides: {
    readonly docs?: Readonly<Record<string, string>>;
    readonly vocabulariesSource?: string;
    readonly sources?: Readonly<Record<string, string>>;
  }): EventsCataloguedInput {
    const docs = new Map(realInput.docs);
    for (const [path, text] of Object.entries(overrides.docs ?? {})) {
      docs.set(path, text);
    }
    const sources = new Map(realInput.sources);
    for (const [path, text] of Object.entries(overrides.sources ?? {})) {
      sources.set(path, text);
    }
    return {
      docs,
      vocabulariesSource: overrides.vocabulariesSource ?? realInput.vocabulariesSource,
      sources,
    };
  }

  test("the real tree has no red line and scans real non-test sources only", () => {
    expect(realInput.sources.has("apps/api/src/services/ledger/events.ts")).toBe(true);
    expect(realInput.sources.has("apps/api/src/services/notifications/events.test.ts")).toBe(false);
    expect(checkEventsCatalogued(realInput)).toEqual([]);
  });

  test("valid emit(), dynamic emit(), valid emitNotice(), aliased imports, @sumdoor/db root import, and parameter shadowing pass", () => {
    const problems = checkEventsCatalogued(
      withPlanted({
        sources: {
          "apps/api/src/services/ledger/valid-caller.ts": [
            'import { emit as send, emitNotice as notice, registerActivityEvents as reg } from "../notifications/events.ts";',
            'import * as vocab from "@sumdoor/db/vocabularies";',
            'import { LANE_A_ACTIVITY_TYPES as T } from "@sumdoor/db/vocabularies";',
            'import { LANE_A_ACTIVITY_TYPES as DB_ROOT_T } from "@sumdoor/db";',
            'const EVENT_NAME = "account.created";',
            'const type = "csv";',
            "reg(vocab.LANE_A_ACTIVITY_TYPES, [",
            '  { event: EVENT_NAME, activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
            "reg(T, [",
            '  { event: "wallet.created", activities: [{ type: "wallet_created", band: "audit", priority: 4 }] },',
            "]);",
            "reg(DB_ROOT_T, [",
            '  { event: "tag.created", activities: [{ type: "tag_created", band: "audit", priority: 4 }] },',
            "]);",
            'send(db, env, [{ event: EVENT_NAME, keyParts: ["1"], payload: {} }]);',
            "send(db, env, result.events);",
            "send(db, env, [{ ...existingEvent, groupId: 'g-1' }]);",
            'notice(db, { ...env, type: "account_created", priority: 2, dedupKey: "k", payload: {} });',
            "function forward(db: unknown, env: Record<string, unknown>, type: string) {",
            '  return notice(db, { ...env, type, priority: 2, dedupKey: "k", payload: {} });',
            "}",
            "export { type, forward };",
          ].join("\n"),
        },
      }),
    );
    expect(problems).toEqual([]);
  });

  test("[control:B07-S7-UNCATALOGUED-EVENT] a planted registration of an event with no row in domain/events.md reds", () => {
    const problems = checkEventsCatalogued(
      withPlanted({
        sources: {
          "apps/api/src/services/ledger/events.ts": [
            'import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            'import { registerActivityEvents } from "../notifications/events";',
            "registerActivityEvents(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "account.ghosted", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
          ].join("\n"),
        },
      }),
    );
    expect(problems).toEqual([
      'apps/api/src/services/ledger/events.ts:4: registered event "account.ghosted" has no row in docs/product/domain/events.md §2',
    ]);
  });

  test("[control:B07-S7-UNLISTED-ACTIVITY-TYPE] a planted registration whose activity type no tuple lists reds", () => {
    const problems = checkEventsCatalogued(
      withPlanted({
        sources: {
          "apps/api/src/services/ledger/events.ts": [
            'import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            'import { registerActivityEvents } from "../notifications/events";',
            "registerActivityEvents(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "account.created", activities: [{ type: "unlisted_activity", band: "audit", priority: 4 }] },',
            "]);",
          ].join("\n"),
        },
      }),
    );
    expect(problems).toEqual([
      'apps/api/src/services/ledger/events.ts:4: activity type "unlisted_activity" for "account.created" is listed in no activity-type tuple in packages/db/src/vocabularies.ts',
      'apps/api/src/services/ledger/events.ts:4: activity type "unlisted_activity" for "account.created" is not listed in the Activity column of docs/product/domain/events.md:77',
    ]);
  });

  test("a planted registration using a local tuple array or mismatched Activity column reds", () => {
    const localTuple = checkEventsCatalogued(
      withPlanted({
        sources: {
          "apps/api/src/services/ledger/events.ts": [
            'import { registerActivityEvents } from "../notifications/events";',
            'const LOCAL = ["account_created"] as const;',
            "registerActivityEvents(LOCAL, [",
            '  { event: "account.created", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
          ].join("\n"),
        },
      }),
    );
    expect(localTuple).toEqual([
      "apps/api/src/services/ledger/events.ts:3: registerActivityEvents() must pass an exported *_ACTIVITY_TYPES tuple from packages/db/src/vocabularies.ts",
    ]);

    const mismatched = checkEventsCatalogued(
      withPlanted({
        sources: {
          "apps/api/src/services/ledger/events.ts": [
            'import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            'import { registerActivityEvents } from "../notifications/events";',
            "registerActivityEvents(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "account.created", activities: [{ type: "wallet_created", band: "audit", priority: 4 }] },',
            "]);",
          ].join("\n"),
        },
      }),
    );
    expect(mismatched).toEqual([
      'apps/api/src/services/ledger/events.ts:4: activity type "wallet_created" for "account.created" is not listed in the Activity column of docs/product/domain/events.md:77',
    ]);
  });

  test("planted emit(), emitNotice(), and defaultActivityRegistry.register() breaches red while unrelated local emit() passes", () => {
    const problems = checkEventsCatalogued(
      withPlanted({
        sources: {
          "apps/api/src/services/ledger/caller.ts": [
            'import * as notif from "../notifications/events";',
            'import { defaultActivityRegistry } from "../notifications/registry";',
            'import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            'notif.emit(db, env, [{ event: "ledger.unlisted", keyParts: ["1"], payload: {} }]);',
            'notif.emit("ledger.direct_unlisted");',
            'notif.emitNotice(db, { ...env, type: "bogus_notice", priority: 2, dedupKey: "k", payload: {} });',
            "defaultActivityRegistry.register(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "ledger.bypass", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
          ].join("\n"),
          "packages/cli/src/local-helper.ts": [
            "function emit(code: string) { return code; }",
            'emit("not.an.event");',
          ].join("\n"),
        },
      }),
    );
    expect(problems).toEqual([
      'apps/api/src/services/ledger/caller.ts:4: emit() event "ledger.unlisted" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/caller.ts:5: emit() event "ledger.direct_unlisted" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/caller.ts:6: emitNotice() activity type "bogus_notice" is listed in no activity-type tuple in packages/db/src/vocabularies.ts',
      'apps/api/src/services/ledger/caller.ts:6: emitNotice() activity type "bogus_notice" is not listed in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/caller.ts:8: registered event "ledger.bypass" has no row in docs/product/domain/events.md §2',
    ]);
  });

  test("context-map.md §5 leaving events-are-catalogued pending or wrong block reds", () => {
    const contextMap = realInput.docs.get("docs/product/domain/context-map.md") ?? "";
    const row = contextMap
      .split("\n")
      .findIndex((line) => line.startsWith("| `events-are-catalogued` |"));
    const where = `docs/product/domain/context-map.md:${row + 1}`;
    const pendingProblems = checkEventsCatalogued(
      withPlanted({
        docs: {
          "docs/product/domain/context-map.md": contextMap.replace(
            "| `events-are-catalogued` | every `emit('<x>.<y>')` string has a row in [`events.md`](./events.md) and an activity type in `vocabularies.ts` | `docs:check` | active · B07 |",
            "| `events-are-catalogued` | every `emit('<x>.<y>')` string has a row in [`events.md`](./events.md) and an activity type in `vocabularies.ts` | `docs:check` | pending → B07 |",
          ),
        },
      }),
    );
    expect(pendingProblems).toEqual([
      `${where}: events-are-catalogued Status is "pending → B07"; expected "active · B07"`,
    ]);

    const wrongBlockProblems = checkEventsCatalogued(
      withPlanted({
        docs: {
          "docs/product/domain/context-map.md": contextMap.replace(
            "| `events-are-catalogued` | every `emit('<x>.<y>')` string has a row in [`events.md`](./events.md) and an activity type in `vocabularies.ts` | `docs:check` | active · B07 |",
            "| `events-are-catalogued` | every `emit('<x>.<y>')` string has a row in [`events.md`](./events.md) and an activity type in `vocabularies.ts` | `docs:check` | active · B99 |",
          ),
        },
      }),
    );
    expect(wrongBlockProblems).toEqual([
      `${where}: events-are-catalogued Status is "active · B99"; expected "active · B07"`,
    ]);
  });

  test("catches mixed spreads, joinTransactionUpdatedEvents, conditionals, wrapped trailing spreads, computed keys, and spread args", () => {
    const problems = checkEventsCatalogued(
      withPlanted({
        sources: {
          "apps/api/src/services/ledger/spreads.ts": [
            'import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            'import { joinTransactionUpdatedEvents } from "@sumdoor/db/queries/events";',
            'import { emit, emitNotice, registerActivityEvents } from "../notifications/events";',
            'const override = (() => ({ event: "account.ghosted" }))();',
            'const dynKey = (() => "event")();',
            "const wrapped = { ...override };",
            'const wrappedKey = { [dynKey]: "account.ghosted" };',
            "registerActivityEvents(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "account.created", ...override, activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            '  { event: "account.created", [dynKey]: "account.ghosted", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            '  { event: "account.created", ...wrapped, activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            '  { event: "account.created", ...wrappedKey, activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
            'emit(tx, env, [...updated.events, { event: "account.ghosted", keyParts: ["1"], payload: {} }]);',
            'emit(tx, env, joinTransactionUpdatedEvents([...updated.events, { event: "account.joined_ghost", keyParts: ["1"], payload: {} }]));',
            'emit(tx, env, [cond ? { event: "bad.a", keyParts: ["1"], payload: {} } : { event: "bad.b", keyParts: ["1"], payload: {} }]);',
            'emit(tx, env, [{ event: dynEvent, keyParts: ["1"], payload: {} }]);',
            'emit(tx, env, [{ event: "account.created", ...override, keyParts: ["1"], payload: {} }]);',
            'emit(tx, env, [{ [dynKey]: "account.ghosted", keyParts: ["1"], payload: {} }]);',
            'emit(...[tx, env], [{ event: "account.spread_arg", keyParts: ["1"], payload: {} }]);',
            'emitNotice(tx, { ...env, type: "account_created", ...override, priority: 2, dedupKey: "k", payload: {} });',
            'emitNotice(tx, { ...env, type: "account_created", ...wrapped, priority: 2, dedupKey: "k", payload: {} });',
            'emitNotice(tx, cond ? { ...env, type: "bogus_a", priority: 2, dedupKey: "k", payload: {} } : { ...env, type: "bogus_b", priority: 2, dedupKey: "k", payload: {} });',
            'emitNotice(tx, { ...env, type: cond ? "account_created" : "bogus_branch", priority: 2, dedupKey: "k", payload: {} });',
          ].join("\n"),
        },
      }),
    );
    expect(problems).toEqual([
      "apps/api/src/services/ledger/spreads.ts:9: registerActivityEvents() entry must declare a static string event name",
      "apps/api/src/services/ledger/spreads.ts:10: registerActivityEvents() entry must declare a static string event name",
      "apps/api/src/services/ledger/spreads.ts:11: registerActivityEvents() entry must declare a static string event name",
      "apps/api/src/services/ledger/spreads.ts:12: registerActivityEvents() entry must declare a static string event name",
      'apps/api/src/services/ledger/spreads.ts:14: emit() event "account.ghosted" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/spreads.ts:15: emit() event "account.joined_ghost" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/spreads.ts:16: emit() event "bad.a" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/spreads.ts:16: emit() event "bad.b" has no row in docs/product/domain/events.md §2',
      "apps/api/src/services/ledger/spreads.ts:17: emit() event literal must declare a static string event name",
      "apps/api/src/services/ledger/spreads.ts:18: emit() event literal must declare a static string event name",
      "apps/api/src/services/ledger/spreads.ts:19: emit() event literal must declare a static string event name",
      'apps/api/src/services/ledger/spreads.ts:20: emit() event "account.spread_arg" has no row in docs/product/domain/events.md §2',
      "apps/api/src/services/ledger/spreads.ts:21: emitNotice() type must not be shadowed by a trailing dynamic spread or computed key",
      "apps/api/src/services/ledger/spreads.ts:22: emitNotice() type must not be shadowed by a trailing dynamic spread or computed key",
      'apps/api/src/services/ledger/spreads.ts:23: emitNotice() activity type "bogus_a" is listed in no activity-type tuple in packages/db/src/vocabularies.ts',
      'apps/api/src/services/ledger/spreads.ts:23: emitNotice() activity type "bogus_a" is not listed in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/spreads.ts:23: emitNotice() activity type "bogus_b" is listed in no activity-type tuple in packages/db/src/vocabularies.ts',
      'apps/api/src/services/ledger/spreads.ts:23: emitNotice() activity type "bogus_b" is not listed in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/spreads.ts:24: emitNotice() activity type "bogus_branch" is listed in no activity-type tuple in packages/db/src/vocabularies.ts',
      'apps/api/src/services/ledger/spreads.ts:24: emitNotice() activity type "bogus_branch" is not listed in docs/product/domain/events.md §2',
    ]);
  });

  test("enforces lexical scope isolation, local aliases, namespace registries, barrels, TS containers, and dynamic imports", () => {
    const notifEventsSource =
      realInput.sources.get("apps/api/src/services/notifications/events.ts") ?? "";
    const notifBaseLineCount = notifEventsSource.split("\n").length;
    const problems = checkEventsCatalogued(
      withPlanted({
        sources: {
          "apps/api/src/services/notifications/barrel.ts": [
            'export { emit as publish, registerActivityEvents as registerViaBarrel } from "./events";',
          ].join("\n"),
          "apps/api/src/services/ledger/scoped.ts": [
            'import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            'import { registerActivityEvents } from "../notifications/events";',
            'const VALID = [{ event: "account.created", activities: [{ type: "account_created", band: "audit", priority: 4 }] }];',
            "export function first() {",
            '  const REGS = [{ event: "account.ghosted", activities: [{ type: "account_created", band: "audit", priority: 4 }] }];',
            "  registerActivityEvents(LANE_A_ACTIVITY_TYPES, REGS);",
            "}",
            "export function second() {",
            '  const REGS = [{ event: "account.created", activities: [{ type: "account_created", band: "audit", priority: 4 }] }];',
            "  return REGS;",
            "}",
            "export function shadowed() {",
            '  let VALID = [{ event: "account.ghosted", activities: [{ type: "account_created", band: "audit", priority: 4 }] }];',
            "  registerActivityEvents(LANE_A_ACTIVITY_TYPES, VALID);",
            "}",
          ].join("\n"),
          "apps/api/src/services/ledger/aliases.ts": [
            'import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            'import * as regNs from "../notifications/registry";',
            'import * as evNs from "../notifications/events";',
            'import { publish, registerViaBarrel } from "../notifications/barrel";',
            "const T = LANE_A_ACTIVITY_TYPES;",
            "const { register } = regNs.defaultActivityRegistry;",
            "const { emit: send } = evNs;",
            "regNs.defaultActivityRegistry.register(T, [",
            '  { event: "account.ns_ghost", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
            "register(T, [",
            '  { event: "account.destructured_ghost", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
            'send(db, env, [{ event: "account.send_ghost", keyParts: ["1"], payload: {} }]);',
            'publish(db, env, [{ event: "account.barrel_ghost", keyParts: ["1"], payload: {} }]);',
            "registerViaBarrel(T, []);",
            "namespace Hidden {",
            '  evNs.emit(db, env, [{ event: "account.ns_block_ghost", keyParts: ["1"], payload: {} }]);',
            "}",
            'const dyn = import("../notifications/events");',
          ].join("\n"),
          "apps/api/src/services/notifications/events.ts": [
            notifEventsSource,
            'import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            "registerActivityEvents(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "notification.ghosted", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
          ].join("\n"),
        },
      }),
    );
    expect(problems).toEqual([
      'apps/api/src/services/ledger/aliases.ts:9: registered event "account.ns_ghost" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/aliases.ts:12: registered event "account.destructured_ghost" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/aliases.ts:14: emit() event "account.send_ghost" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/aliases.ts:15: emit() event "account.barrel_ghost" has no row in docs/product/domain/events.md §2',
      "apps/api/src/services/ledger/aliases.ts:16: registerActivityEvents() registrations must be a non-empty static array",
      'apps/api/src/services/ledger/aliases.ts:18: emit() event "account.ns_block_ghost" has no row in docs/product/domain/events.md §2',
      "apps/api/src/services/ledger/aliases.ts:20: dynamic import() of notifications events/registry is not statically inspectable",
      'apps/api/src/services/ledger/scoped.ts:5: registered event "account.ghosted" has no row in docs/product/domain/events.md §2',
      "apps/api/src/services/ledger/scoped.ts:14: registerActivityEvents() registrations must be statically inspectable",
      `apps/api/src/services/notifications/events.ts:${notifBaseLineCount + 3}: registered event "notification.ghosted" has no row in docs/product/domain/events.md §2`,
    ]);
  });

  test("catches multi-star barrels, trailing-slash imports, value/default re-exports, StaticBlock, unbraced var, mutable/nested/object callee aliases", () => {
    const problems = checkEventsCatalogued(
      withPlanted({
        sources: {
          "apps/api/src/services/notifications/index.ts": [
            'export * from "./registry";',
            'export * from "./events";',
          ].join("\n"),
          "apps/api/src/services/notifications/helper.ts": [
            'import { emit, registerActivityEvents } from "./events";',
            "export const regHelper = registerActivityEvents;",
            "export default emit;",
          ].join("\n"),
          "apps/api/src/services/ledger/bypasses.ts": [
            'import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            'import { emit as starEmit, registerActivityEvents as starReg } from "../notifications";',
            'import { defaultActivityRegistry as slashReg } from "../notifications/";',
            'import defaultEmit, { regHelper } from "../notifications/helper";',
            'import * as regNs from "../notifications/registry";',
            'import * as evNs from "../notifications/events";',
            'const REGS = [{ event: "account.created", activities: [{ type: "account_created", band: "audit", priority: 4 }] }];',
            "starReg(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "account.star_ghost", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
            'starEmit(tx, env, [{ event: "account.star_emit", keyParts: ["1"], payload: {} }]);',
            "slashReg.register(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "account.slash_ghost", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
            "regHelper(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "account.helper_ghost", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
            'defaultEmit(tx, env, [{ event: "account.default_ghost", keyParts: ["1"], payload: {} }]);',
            "class Boot {",
            "  static {",
            '    const REGS = [{ event: "account.static_ghost", activities: [{ type: "account_created", band: "audit", priority: 4 }] }];',
            "    starReg(LANE_A_ACTIVITY_TYPES, REGS);",
            "    const send = starEmit;",
            '    send(tx, env, [{ event: "account.static_emit", keyParts: ["1"], payload: {} }]);',
            "  }",
            "}",
            "export function unbracedVar(flag: boolean) {",
            '  if (flag) var REGS = [{ event: "account.var_ghost", activities: [{ type: "account_created", band: "audit", priority: 4 }] }];',
            "  starReg(LANE_A_ACTIVITY_TYPES, REGS);",
            "}",
            "let mutReg = starReg;",
            "mutReg(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "account.mut_ghost", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
            "const { defaultActivityRegistry: { register: nestedReg } } = regNs;",
            "nestedReg(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "account.nested_ghost", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
            'const K = "emit";',
            "const { [K]: compEmit = noop } = evNs;",
            'compEmit(tx, env, [{ event: "account.comp_ghost", keyParts: ["1"], payload: {} }]);',
            "const api = { reg: starReg };",
            "api.reg(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "account.obj_ghost", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
            'const dynSlash = import("../notifications/");',
            'const dynHelper = import("../notifications/helper");',
          ].join("\n"),
        },
      }),
    );
    expect(problems).toEqual([
      'apps/api/src/services/ledger/bypasses.ts:9: registered event "account.star_ghost" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/bypasses.ts:11: emit() event "account.star_emit" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/bypasses.ts:13: registered event "account.slash_ghost" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/bypasses.ts:16: registered event "account.helper_ghost" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/bypasses.ts:18: emit() event "account.default_ghost" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/bypasses.ts:21: registered event "account.static_ghost" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/bypasses.ts:24: emit() event "account.static_emit" has no row in docs/product/domain/events.md §2',
      "apps/api/src/services/ledger/bypasses.ts:29: registerActivityEvents() registrations must be statically inspectable",
      'apps/api/src/services/ledger/bypasses.ts:33: registered event "account.mut_ghost" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/bypasses.ts:37: registered event "account.nested_ghost" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/bypasses.ts:41: emit() event "account.comp_ghost" has no row in docs/product/domain/events.md §2',
      'apps/api/src/services/ledger/bypasses.ts:44: registered event "account.obj_ghost" has no row in docs/product/domain/events.md §2',
      "apps/api/src/services/ledger/bypasses.ts:46: dynamic import() of notifications events/registry is not statically inspectable",
      "apps/api/src/services/ledger/bypasses.ts:47: dynamic import() of notifications events/registry is not statically inspectable",
    ]);
  });

  test("rejects mutable destructured data, computed keys followed by opaque spreads, and survives cyclic member expressions", () => {
    const problems = checkEventsCatalogued(
      withPlanted({
        sources: {
          "apps/api/src/services/ledger/r3-edge.ts": [
            'import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            'import * as evNs from "../notifications/events";',
            'import { emit, emitNotice, registerActivityEvents } from "../notifications/events";',
            "let { regs } = {",
            '  regs: [{ event: "account.created", activities: [{ type: "account_created", band: "audit", priority: 4 }] }],',
            "};",
            'regs = [{ event: "account.ghosted", activities: [{ type: "account_created", band: "audit", priority: 4 }] }];',
            "registerActivityEvents(LANE_A_ACTIVITY_TYPES, regs);",
            'var { ev } = { ev: "account.created" };',
            'ev = "account.ghosted";',
            'emit(tx, env, [{ event: ev, keyParts: ["1"], payload: {} }]);',
            "let { emit: mutDestrEmit } = evNs;",
            'mutDestrEmit(tx, env, [{ event: "account.mut_destr_ghost", keyParts: ["1"], payload: {} }]);',
            'const dynKey = (() => "event")();',
            'const dynNoticeKey = (() => "type")();',
            'emit(tx, env, [{ [dynKey]: "account.ghosted", ...extra, keyParts: ["1"], payload: {} }]);',
            'emitNotice(tx, { [dynNoticeKey]: "bogus_notice", ...env, priority: 2, dedupKey: "k", payload: {} });',
            "const a = { fn: b.fn };",
            "const b = { fn: a.fn };",
            "a.fn();",
            "const selfObj = { fn: selfObj.fn };",
            "selfObj.fn();",
          ].join("\n"),
        },
      }),
    );
    expect(problems).toEqual([
      "apps/api/src/services/ledger/r3-edge.ts:8: registerActivityEvents() registrations must be statically inspectable",
      "apps/api/src/services/ledger/r3-edge.ts:11: emit() event literal must declare a static string event name",
      'apps/api/src/services/ledger/r3-edge.ts:13: emit() event "account.mut_destr_ghost" has no row in docs/product/domain/events.md §2',
      "apps/api/src/services/ledger/r3-edge.ts:16: emit() event literal must declare a static string event name",
      "apps/api/src/services/ledger/r3-edge.ts:17: emitNotice() type must not be shadowed by a trailing dynamic spread or computed key",
    ]);
  });

  test("catches parser column shift, malformed activity tokens, sparse holes, cycles, emitNotice events.md mismatch, no-activity events, wrong-lane tuples, and empty service events files", () => {
    const eventsMd = realInput.docs.get("docs/product/domain/events.md") ?? "";
    const shiftedMd = eventsMd.replace(
      "| `account.created` | Ledger · `createAccount` / `accounts.createManual` · B07, B08 | `accountId`, `walletId?`, `kind`, `classification`, `currency`, `manual` | Notifications → audit; UI → broadcast | `account_created` (audit · 4; `undo` = null) | `accountId` |",
      "| `account.created` | Ledger · `createAccount` / `accounts.createManual` · B07, B08 | `accountId` | `walletId?` | Notifications → audit; UI → broadcast | `account_created` (audit · 4; `undo` = null) | `accountId` |",
    );
    expect(
      checkEventsCatalogued(withPlanted({ docs: { "docs/product/domain/events.md": shiftedMd } })),
    ).toContain("docs/product/domain/events.md:77: expected 6 columns, got 7");

    const badActivityMd = eventsMd.replace(
      "`account_created` (audit · 4; `undo` = null)",
      "`account-created` (audit · 4; `undo` = null)",
    );
    expect(
      checkEventsCatalogued(
        withPlanted({ docs: { "docs/product/domain/events.md": badActivityMd } }),
      ),
    ).toContain(
      'docs/product/domain/events.md:77: "account-created" in Activity column is not a valid snake_case activity type',
    );

    const dupVocab = `${realInput.vocabulariesSource ?? ""}\nexport const LANE_Z_ACTIVITY_TYPES = ["wallet_created", "orphan_only_in_vocab"] as const;\n`;
    const edgeProblems = checkEventsCatalogued(
      withPlanted({
        vocabulariesSource: dupVocab,
        sources: {
          "apps/api/src/services/emptyctx/events.ts": "export const ready = true;\n",
          "apps/api/src/services/ledger/edge.ts": [
            'import { LANE_A_ACTIVITY_TYPES, LANE_Z_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            'import { emitNotice, registerActivityEvents } from "../notifications/events";',
            "const cycleA = [...cycleB];",
            "const cycleB = [...cycleA];",
            "registerActivityEvents(LANE_A_ACTIVITY_TYPES, cycleA);",
            "registerActivityEvents(LANE_A_ACTIVITY_TYPES, [",
            '  { event: "space.erased", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            '  { event: "account.created", activities: [,] },',
            '  { event: "merchant.taken_down", activities: [{ type: "platform_audit", band: "audit", priority: 4 }] },',
            "]);",
            "registerActivityEvents(LANE_Z_ACTIVITY_TYPES, [",
            '  { event: "account.created", activities: [{ type: "account_created", band: "audit", priority: 4 }] },',
            "]);",
            'emitNotice(db, { ...env, type: "orphan_only_in_vocab", priority: 2, dedupKey: "k", payload: {} });',
          ].join("\n"),
        },
      }),
    );
    expect(edgeProblems).toEqual([
      "apps/api/src/services/emptyctx/events.ts:1: service events file contains no registerActivityEvents() call",
      "apps/api/src/services/ledger/edge.ts:5: registerActivityEvents() registrations must be statically inspectable",
      'apps/api/src/services/ledger/edge.ts:7: event "space.erased" registers activity "account_created", but docs/product/domain/events.md:43 marks it as writing no Activity row',
      'apps/api/src/services/ledger/edge.ts:8: activity spec for "account.created" must be an object literal',
      'apps/api/src/services/ledger/edge.ts:9: activity type "platform_audit" for "merchant.taken_down" is listed in no activity-type tuple in packages/db/src/vocabularies.ts',
      'apps/api/src/services/ledger/edge.ts:9: event "merchant.taken_down" registers activity "platform_audit", but docs/product/domain/events.md:56 marks it as writing no Activity row',
      'apps/api/src/services/ledger/edge.ts:12: activity type "account_created" for "account.created" is not in LANE_Z_ACTIVITY_TYPES of packages/db/src/vocabularies.ts',
      'apps/api/src/services/ledger/edge.ts:14: emitNotice() activity type "orphan_only_in_vocab" is not listed in docs/product/domain/events.md §2',
    ]);
  });

  test("covers slash-separated events, duplicate or malformed catalogue and vocabulary entries, dynamic registration fields, and require()", () => {
    const eventsMd = realInput.docs.get("docs/product/domain/events.md") ?? "";
    const dupAndBadMd = eventsMd.replace(
      "| `wallet.created` | Ledger · `createWallet` / `wallets.upsert` · B07, B08 | `walletId` | Notifications → audit; UI → broadcast | `wallet_created` (audit · 4; `undo` = null) | `walletId` |",
      [
        "| `account.created` | Ledger · `createAccount` · B07 | `accountId` | Notifications → audit | `account_created` (audit · 4) | `accountId` |",
        "| `BadEventName` | Ledger · `createWallet` · B07 | `walletId` | Notifications → audit | `wallet_created` (audit · 4) | `walletId` |",
      ].join("\n"),
    );
    const mdProblems = checkEventsCatalogued(
      withPlanted({ docs: { "docs/product/domain/events.md": dupAndBadMd } }),
    );
    expect(mdProblems).toContain(
      'docs/product/domain/events.md:79: event "account.created" duplicates line 77',
    );
    expect(mdProblems).toContain(
      'docs/product/domain/events.md:80: "BadEventName" is not a valid <prefix>.<name> event id',
    );

    const badVocab = `${realInput.vocabulariesSource ?? ""}\nexport const LANE_C_ACTIVITY_TYPES = ["dup_type", "dup_type", dynamicItem] as const;\n`;
    const vocabProblems = checkEventsCatalogued(withPlanted({ vocabulariesSource: badVocab }));
    expect(
      vocabProblems.some((line) =>
        line.includes('LANE_C_ACTIVITY_TYPES lists duplicate type "dup_type"'),
      ),
    ).toBe(true);
    expect(
      vocabProblems.some((line) =>
        line.includes("LANE_C_ACTIVITY_TYPES contains a non-literal or invalid activity type"),
      ),
    ).toBe(true);

    const slashVocab = `${realInput.vocabulariesSource ?? ""}\nexport const LANE_Z_ACTIVITY_TYPES = ["merchant_rejected", "merchant_retired", "undo"] as const;\n`;
    const slashOk = checkEventsCatalogued(
      withPlanted({
        vocabulariesSource: slashVocab,
        sources: {
          "apps/api/src/services/platform/events.ts": [
            'import { LANE_Z_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            'import { registerActivityEvents } from "../notifications/events";',
            "registerActivityEvents(LANE_Z_ACTIVITY_TYPES, [",
            '  { event: "merchant.rejected", activities: [{ type: "merchant_rejected", band: "notify", priority: 3 }] },',
            '  { event: "merchant.retired", activities: [{ type: "merchant_retired", band: "audit", priority: 4 }] },',
            "]);",
          ].join("\n"),
        },
      }),
    );
    expect(slashOk).toEqual([]);

    const dynAndParenProblems = checkEventsCatalogued(
      withPlanted({
        vocabulariesSource: slashVocab,
        sources: {
          "apps/api/src/services/ledger/dyn.ts": [
            'import { LANE_Z_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";',
            'import { registerActivityEvents } from "../notifications/events";',
            'const mod = require("../notifications/events");',
            "registerActivityEvents(LANE_Z_ACTIVITY_TYPES, [",
            "  notAnObject,",
            '  { event: dynEvent, activities: [{ type: "merchant_rejected", band: "notify", priority: 3 }] },',
            '  { event: "merchant.rejected", activities: [] },',
            '  { event: "merchant.rejected", activities: [{ type: dynType, band: "notify", priority: 3 }] },',
            '  { event: "account.updated", activities: [{ type: "undo", band: "audit", priority: 4 }] },',
            "]);",
          ].join("\n"),
        },
      }),
    );
    expect(dynAndParenProblems).toEqual([
      "apps/api/src/services/ledger/dyn.ts:3: dynamic require() of notifications events/registry is not statically inspectable",
      "apps/api/src/services/ledger/dyn.ts:5: registerActivityEvents() entry must be an object literal",
      "apps/api/src/services/ledger/dyn.ts:6: registerActivityEvents() entry must declare a static string event name",
      'apps/api/src/services/ledger/dyn.ts:7: registered event "merchant.rejected" must declare a static non-empty activities array',
      'apps/api/src/services/ledger/dyn.ts:8: activity spec for "merchant.rejected" must declare a static string type',
      'apps/api/src/services/ledger/dyn.ts:9: activity type "undo" for "account.updated" is not listed in the Activity column of docs/product/domain/events.md:78',
    ]);
  });
});
