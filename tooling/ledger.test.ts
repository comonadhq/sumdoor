import { describe, expect, test } from "bun:test";

import { readTree } from "./docs-check/read";
import { checkSessionLog, checkTotals, type Commit, readLog } from "./ledger";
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

  test("the real tree's Session logs agree with git log [control:S0-live]", () => {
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

  test("the merged date is the London date of the commit, not its UTC date [control:S0-history]", () => {
    const late = [{ committed: "2026-10-09T23:30:00Z", subject: "B01/S1 — Monorepo root (#236)" }];
    expect(check([S1.replace("merged 2026-10-09", "merged 2026-10-10")], late)).toEqual([]);
    expect(check([S1], late)).toEqual([
      `${BRIEF}:9: B01/S1's row says merged 2026-10-09; git log merged #236 on 2026-10-10 (Europe/London)`,
    ]);
  });

  test("a pending row with no squash passes as its brief's last row and reds anywhere else", () => {
    const S3 = "### S3 — 2026-10-11 · PR #250 · merged —";
    expect(check([S1, S2, S3])).toEqual([]);
    expect(check([S1, S3, S2])).toEqual([
      `${BRIEF}:12: git log holds no squash of B01/S3; only the brief's last row may wait for its merge`,
    ]);
  });

  test("a row says merged — until its squash: as the brief's last row it passes, and once squashed it reds [control:S0-pending]", () => {
    const S3 = "### S3 — 2026-10-11 · PR #250 · merged —";
    expect(check([S1, S2, S3])).toEqual([]);
    expect(check([S1, S2, S3.replace("merged —", "merged 2099-01-01")])).toEqual([
      `${BRIEF}:15: B01/S3 has no squash in git log; its row must say merged —`,
    ]);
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

  const stated = (() => {
    const text = tree.docs.get(PROGRAMME) ?? "";
    const match = /^Totals: (.+?) = \*\*(\d+) sessions\*\* \(W0–W3 = (\d+)\)/m.exec(text);
    if (match === null) throw new Error(`${PROGRAMME} has no Totals line`);
    const waves = new Map(
      [...(match[1] ?? "").matchAll(/W(\d) (\d+)/g)].map(([, n, count]) => [
        Number(n),
        Number(count),
      ]),
    );
    const wave = (n: number) => {
      const count = waves.get(n);
      if (count === undefined) throw new Error(`${PROGRAMME}: Totals has no W${n}`);
      return count;
    };
    return { wave, sum: Number(match[2]), range: Number(match[3]) };
  })();

  test("a wave figure, the sum or the range one session off reds", () => {
    const w1 = stated.wave(1);
    const { sum, range } = stated;
    expect(totals((text) => text.replace(`· W1 ${w1} ·`, `· W1 ${w1 + 1} ·`))).toEqual([
      `${PROGRAMME}:${line()}: Totals says W1 ${w1 + 1}; §5's estimates give W1 ${w1}`,
    ]);
    expect(
      totals((text) =>
        text.replace(
          `**${sum} sessions** (W0–W3 = ${range})`,
          `**${sum - 1} sessions** (W0–W3 = ${range + 1})`,
        ),
      ),
    ).toEqual([
      `${PROGRAMME}:${line()}: Totals says ${sum - 1} sessions; §5's estimates give ${sum}`,
      `${PROGRAMME}:${line()}: Totals says W0–W3 = ${range + 1}; §5's estimates give ${range}`,
    ]);
  });

  test("a session counts in the wave it runs in: B16b/S3 back in W2 moves one session from W3 [control:P-wave]", () => {
    const [w2, w3] = [stated.wave(2), stated.wave(3)];
    expect(
      totals((text) =>
        text
          .replace("| W2·B; S3 W3·B |", "| W2·B |")
          .replace("| B16b (S1–S2) |", "| B16b |")
          .replace(" → B16b/S3 |", " |"),
      ),
    ).toEqual([
      `${PROGRAMME}:${line()}: Totals says W2 ${w2}; §5's estimates give W2 ${w2 + 1}`,
      `${PROGRAMME}:${line()}: Totals says W3 ${w3}; §5's estimates give W3 ${w3 - 1}`,
    ]);
  });

  test("a wave the line leaves out or adds reds, and so does a missing line", () => {
    const w5 = stated.wave(5);
    const { sum } = stated;
    const without = (text: string) =>
      text
        .replace(` · W5 ${w5} =`, " =")
        .replace(`**${sum} sessions**`, `**${sum - w5} sessions**`);
    expect(totals(without)).toEqual([
      `${PROGRAMME}:${line()}: Totals has no W5; §5's estimates give W5 ${w5}`,
      `${PROGRAMME}:${line()}: Totals says ${sum - w5} sessions; §5's estimates give ${sum}`,
    ]);
    const added = (text: string) =>
      text
        .replace(` · W5 ${w5} =`, ` · W5 ${w5} · W6 1 =`)
        .replace(`**${sum} sessions**`, `**${sum + 1} sessions**`);
    expect(totals(added)).toEqual([
      `${PROGRAMME}:${line()}: Totals says W6 1; §5's estimates give no session in W6`,
      `${PROGRAMME}:${line()}: Totals says ${sum + 1} sessions; §5's estimates give ${sum}`,
    ]);
    const heading = (tree.docs.get(PROGRAMME) ?? "").split("\n").indexOf("## 5. Block ledger") + 1;
    expect(totals((text) => text.replace("Totals: W0", "Total: W0"))).toEqual([
      `${PROGRAMME}:${heading}: §5 has no "Totals: W<n> <count> · … = **<n> sessions** (W<a>–W<b> = <n>)" line`,
    ]);
  });
});
