import { describe, expect, test } from "bun:test";
import { readTree } from "./docs-check/read";
import { type Commit, checkSessionLog, checkTotals, readLog } from "./ledger";
import { REPO_ROOT } from "./never-name";

const BRIEF = "docs/product/blocks/B01.md";
const PROGRAMME = "docs/product/programme.md";

function brief(rows: readonly string[]): string {
  return [
    "# B01 — Scaffold",
    "",
    "## Session log",
    "",
    "```",
    "### S<n> — <date> · PR #<n> · merged <date>",
    "```",
    "",
    ...rows.flatMap((row) => [row, "- Done: it.", ""]),
  ].join("\n");
}

const S1 = "### S1 — 2026-10-08 · PR #236 · merged 2026-10-09";
const S2 = "### S2 — 2026-10-09 · PR #238 · merged 2026-10-10";
const LOG: Commit[] = [
  { committed: "2026-10-10T09:22:24+01:00", subject: "S0 — Board 2026-10-09: DZ-85 (#245)" },
  { committed: "2026-10-10T03:25:55+01:00", subject: "B01/S2 — Never-build list (#238)" },
  { committed: "2026-10-09T23:00:00+01:00", subject: "wip(B01/S2): step 3a — Service" },
  { committed: "2026-10-09T22:21:05+01:00", subject: "B01/S1 — Monorepo root (#236)" },
];

function check(rows: readonly string[], log: readonly Commit[] = LOG): string[] {
  return checkSessionLog(new Map([[BRIEF, brief(rows)]]), log);
}

describe("ledger", () => {
  const tree = readTree();

  test("the real tree's Session logs agree with git log", () => {
    expect(checkSessionLog(tree.docs, readLog(REPO_ROOT))).toEqual([]);
  });

  test("git log is read as each squash's subject and committer date", () => {
    const merged = readLog(REPO_ROOT).find((commit) => commit.subject.endsWith(" (#236)"));
    expect(merged).toEqual({
      committed: "2026-10-09T22:21:05+01:00",
      subject:
        "B01/S1 — Monorepo root, @nech/tsconfig, apps/api with /health, one-page dashboard and website, bootstrap check.yml (#236)",
    });
  });

  test("rows that match each squash pass, the template and non-session subjects aside", () => {
    expect(check([S1, S2])).toEqual([]);
  });

  test("a merged session with no row reds", () => {
    expect(check([S1])).toEqual([
      `${BRIEF}:3: git log merged B01/S2 in #238 on 2026-10-10 and the Session log has no S2 row`,
    ]);
  });

  test("a row naming another PR reds", () => {
    expect(check([S1, S2.replace("#238", "#239")])).toEqual([
      `${BRIEF}:12: B01/S2's row names PR #239; git log merged it in #238`,
    ]);
  });

  test("the merged date is the London date of the commit, not its UTC date", () => {
    const late = [{ committed: "2026-10-09T23:30:00Z", subject: "B01/S1 — Monorepo root (#236)" }];
    expect(check([S1.replace("merged 2026-10-09", "merged 2026-10-10")], late)).toEqual([]);
    expect(check([S1], late)).toEqual([
      `${BRIEF}:9: B01/S1's row says merged 2026-10-09; git log merged #236 on 2026-10-10 (Europe/London)`,
    ]);
  });

  test("a row with no squash passes as its brief's last row and reds anywhere else", () => {
    const S3 = "### S3 — 2026-10-11 · PR #250 · merged 2026-10-12";
    expect(check([S1, S2, S3])).toEqual([]);
    expect(check([S1, S3, S2])).toEqual([
      `${BRIEF}:12: git log holds no squash of B01/S3; only the brief's last row may wait for its merge`,
    ]);
  });

  test("a row says merged — until its squash: as the brief's last row it passes, and once squashed it reds", () => {
    const S3 = "### S3 — 2026-10-11 · PR #250 · merged —";
    expect(check([S1, S2, S3])).toEqual([]);
    expect(check([S1, S2.replace("merged 2026-10-10", "merged —")])).toEqual([
      `${BRIEF}:12: B01/S2's row says merged —; git log merged #238 on 2026-10-10 (Europe/London)`,
    ]);
  });

  test("a row heading of another form reds, and so does a second row for one session", () => {
    expect(check([S1, "### S2 — PR #238", S2])).toEqual([
      `${BRIEF}:12: "### S2 — PR #238" is not a session-log row "### S<n> — <date> · PR #<n> · merged <date>"`,
    ]);
    expect(check([S1, S2, S2])).toEqual([
      `${BRIEF}:15: S2 has a second row; the first is at line 12`,
    ]);
  });

  test("a squash of a block with no brief, and a session merged twice, red", () => {
    const log: Commit[] = [
      ...LOG,
      { committed: "2026-10-11T10:00:00+01:00", subject: "B99/S1 — Nothing (#300)" },
      { committed: "2026-10-11T11:00:00+01:00", subject: "B01/S1 — Again (#301)" },
    ];
    expect(check([S1, S2], log)).toEqual([
      "docs/product/blocks/B01.md: git log merges B01/S1 more than once (#236, #301)",
      "docs/product/blocks/B99.md: git log merged B99/S1 in #300 and the brief is missing",
    ]);
  });

  test("the real Totals line equals §5's sessions counted by wave", () => {
    expect(checkTotals(tree.docs)).toEqual([]);
  });

  function totals(change: (programme: string) => string): string[] {
    const programme = tree.docs.get(PROGRAMME);
    if (programme === undefined) throw new Error(`${PROGRAMME} is not in the tree`);
    return checkTotals(new Map([...tree.docs, [PROGRAMME, change(programme)]]));
  }

  const line = () => {
    const programme = tree.docs.get(PROGRAMME) ?? "";
    return programme.split("\n").findIndex((one) => one.startsWith("Totals:")) + 1;
  };

  test("a wave figure, the sum or the range one session off reds", () => {
    expect(totals((text) => text.replace("· W1 44 ·", "· W1 45 ·"))).toEqual([
      `${PROGRAMME}:${line()}: Totals says W1 45; §5's estimates give W1 44`,
    ]);
    expect(
      totals((text) =>
        text.replace("**292 sessions** (W0–W3 = 194)", "**291 sessions** (W0–W3 = 195)"),
      ),
    ).toEqual([
      `${PROGRAMME}:${line()}: Totals says 291 sessions; §5's estimates give 292`,
      `${PROGRAMME}:${line()}: Totals says W0–W3 = 195; §5's estimates give 194`,
    ]);
  });

  test("a session counts in the wave it runs in: B16/S12 back in W2 moves one session from W3", () => {
    expect(
      totals((text) =>
        text
          .replace("| W2·B; S12 W3·B |", "| W2·B |")
          .replace("| B16 (S1–S11) → B17 |", "| B16 → B17 |")
          .replace(" → B16/S12 |", " |"),
      ),
    ).toEqual([
      `${PROGRAMME}:${line()}: Totals says W2 55; §5's estimates give W2 56`,
      `${PROGRAMME}:${line()}: Totals says W3 61; §5's estimates give W3 60`,
    ]);
  });

  test("a wave the line leaves out or adds reds, and so does a missing line", () => {
    expect(totals((text) => text.replace(" · W5 32 =", " =").replace("292", "260"))).toEqual([
      `${PROGRAMME}:${line()}: Totals has no W5; §5's estimates give W5 32`,
      `${PROGRAMME}:${line()}: Totals says 260 sessions; §5's estimates give 292`,
    ]);
    expect(
      totals((text) => text.replace(" · W5 32 =", " · W5 32 · W6 1 =").replace("292", "293")),
    ).toEqual([
      `${PROGRAMME}:${line()}: Totals says W6 1; §5's estimates give no session in W6`,
      `${PROGRAMME}:${line()}: Totals says 293 sessions; §5's estimates give 292`,
    ]);
    const heading = (tree.docs.get(PROGRAMME) ?? "").split("\n").indexOf("## 5. Block ledger") + 1;
    expect(totals((text) => text.replace("Totals: W0", "Total: W0"))).toEqual([
      `${PROGRAMME}:${heading}: §5 has no "Totals: W<n> <count> · … = **<n> sessions** (W<a>–W<b> = <n>)" line`,
    ]);
  });
});
