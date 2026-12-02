import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  basisOf,
  commandIn,
  type Issue,
  LATEST,
  measure,
  MEASURED_FROM,
  mergedBy,
  mergedSubjects,
  overheadFactor,
  partOf,
  type Pull,
  readRecords,
  type Run,
  type Sample,
  samplesInUse,
  sessionSample,
  spineSample,
  ticketStates,
} from "./samples";

const DAY = 86_400;

// Recorded from `git log origin/main` and `gh` on 2026-10-12, keyed by the command line, then cut
// down by hand. As printed: the log, each PR's title, branch, merge time and first and last commit
// times, and the first line of each claim, hand-off and hardening comment. Not as printed: PR bodies
// keep their first line above a stand-in paragraph, every other comment is left out but for
// placeholder checkpoints, and the nine ticket rows keep their numbers and states under stand-in
// titles (#228 keeps its own).
const RECORDED = join(import.meta.dir, "fixtures/records-2026-10-12.json");
function recorded(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(RECORDED, "utf8"));
  if (typeof parsed !== "object" || parsed === null)
    throw new Error("the fixture is not an object");
  return Object.fromEntries(Object.entries(parsed));
}

/** A `Run` that answers from recorded output and fails, as a command would, on anything else. */
function replay(answers: Record<string, unknown>, calls: string[] = []): Run {
  return (command, args) => {
    const line = [command, ...args].join(" ");
    calls.push(line);
    const answer = answers[line];
    if (answer === undefined) throw new Error(`${line} exited 1: not recorded`);
    return typeof answer === "string" ? answer : JSON.stringify(answer);
  };
}

const pullOf = (change: Partial<Pull> = {}): Pull => ({
  number: 7,
  title: "B09/S1 — a session",
  body: "Part of #70",
  headRefName: "alex/b09-s1-work",
  mergedAt: "2026-10-14T12:00:00Z",
  comments: [],
  firstCommitAt: "2026-10-12T10:00:00Z",
  ...change,
});
const issueOf = (...comments: [createdAt: string, body: string][]): Issue => ({
  number: 70,
  comments: comments.map(([createdAt, body]) => ({ createdAt, body })),
});
const sampleOf = (index: number, change: Partial<Sample> = {}): Sample => ({
  session: `B09/S${index}`,
  pull: index,
  claimedAt: "2026-10-12T09:00:00Z",
  handedOffAt: "2026-10-12T10:00:00Z",
  mergedAt: new Date(Date.parse("2026-10-12T11:00:00Z") + index * 60_000).toISOString(),
  occupancy: index,
  latency: index / 10,
  ...change,
});

const temporary: string[] = [];
afterAll(() => {
  for (const directory of temporary) rmSync(directory, { recursive: true, force: true });
});

describe("the log of origin/main", () => {
  test("a session's squash subject gives its id and PR, and an `S0 — ` subject a spine PR", () => {
    expect(mergedSubjects(String(recorded()["git log origin/main --format=%s"]))).toEqual({
      sessions: [
        { session: "B02/S4", pull: 243 },
        { session: "B02/S3", pull: 241 },
        { session: "B02/S2", pull: 240 },
        { session: "B02/S1", pull: 239 },
        { session: "B01/S2", pull: 238 },
        { session: "B01/S1", pull: 236 },
      ],
      spine: [246, 245],
    });
  });

  test("any other subject names nothing", () => {
    expect(
      mergedSubjects(
        [
          "docs: spec of record",
          "B07/S2 — queries without a pull request number",
          "Revert B07/S2 — queries (#41)",
          "B22b/S3 — card terms (#90)",
          "B05/S2b — portal-only (#55)",
          "S0 — Board 2026-10-11: fold (#246)",
          "S0: not the title form (#9)",
        ].join("\n"),
      ),
    ).toEqual({
      sessions: [
        { session: "B22b/S3", pull: 90 },
        { session: "B05/S2b", pull: 55 },
      ],
      spine: [246],
    });
  });

  test("the issue of a PR is the one its first line names", () => {
    expect(partOf("Part of #178\n\n## Gate")).toBe(178);
    expect(partOf("Part of #178")).toBe(178);
    expect(partOf("Part of #178 and more")).toBeNull();
    expect(partOf("Intro\nPart of #178")).toBeNull();
    expect(partOf("")).toBeNull();
  });
});

describe("the six merged sessions of 2026-10-12", () => {
  const records = readRecords(replay(recorded()));
  const { samples, unsampled, spine } = measure(records);
  const of = (session: string) => samples.find((sample) => sample.session === session);

  test("the readers give six sessions with their issues, two spine PRs and the tickets", () => {
    expect(
      records.sessions.map((one) => [one.session, one.pull.number, one.issue?.number]),
    ).toEqual([
      ["B02/S4", 243, 184],
      ["B02/S3", 241, 183],
      ["B02/S2", 240, 182],
      ["B02/S1", 239, 181],
      ["B01/S2", 238, 179],
      ["B01/S1", 236, 178],
    ]);
    expect(records.spine.map((one) => [one.pull.number, one.issue?.number])).toEqual([
      [246, 124],
      [245, 124],
    ]);
    expect(records.tickets).toHaveLength(9);
    expect(unsampled).toEqual([]);
  });

  test("an issue two PRs name is read once", () => {
    const calls: string[] = [];
    readRecords(replay(recorded(), calls));
    expect(calls.filter((line) => line.startsWith("gh issue view 124 "))).toHaveLength(1);
    expect(calls[0]).toBe("git log origin/main --format=%s");
  });

  test("B01/S1: claimed and handed off on Thursday evening, merged on Friday evening", () => {
    expect(of("B01/S1")).toEqual({
      session: "B01/S1",
      pull: 236,
      claimedAt: "2026-10-08T21:26:22Z",
      handedOffAt: "2026-10-08T21:48:11Z",
      mergedAt: "2026-10-09T21:21:06Z",
      // 21:26:22 → 21:48:11 is 21 min 49 s; 21:48:11 → 21:21:06 the next day is 23 h 32 min 55 s.
      occupancy: expect.closeTo(1309 / DAY, 12),
      latency: expect.closeTo(84_775 / DAY, 12),
    });
  });

  test("B01/S2: its merge falls on a Saturday, so its latency ends at Friday's London midnight", () => {
    // Claim 06:06:39Z → hand-off 08:04:02Z is 1 h 57 min 23 s. The hand-off is 09:04:02 in London
    // (UTC+1); Friday ends 14 h 55 min 58 s later and the merge at 03:25 on Saturday adds nothing.
    expect(of("B01/S2")?.occupancy).toBeCloseTo(7043 / DAY, 12);
    expect(of("B01/S2")?.latency).toBeCloseTo(53_758 / DAY, 12);
    expect(of("B01/S2")?.mergedAt).toBe("2026-10-10T02:25:55Z");
  });

  test("B02/S1, S2 and S3: handed off on Friday, merged on Saturday", () => {
    // Occupancy 43 min 18 s, 1 h 04 min 22 s, 1 h 02 min 16 s; latency from each hand-off to 23:00Z.
    expect([of("B02/S1")?.occupancy, of("B02/S2")?.occupancy, of("B02/S3")?.occupancy]).toEqual([
      expect.closeTo(2598 / DAY, 12),
      expect.closeTo(3862 / DAY, 12),
      expect.closeTo(3736 / DAY, 12),
    ]);
    expect([of("B02/S1")?.latency, of("B02/S2")?.latency, of("B02/S3")?.latency]).toEqual([
      expect.closeTo(46_535 / DAY, 12),
      expect.closeTo(36_392 / DAY, 12),
      expect.closeTo(14_175 / DAY, 12),
    ]);
  });

  test("B02/S4: its hand-off and its merge fall on the weekend", () => {
    // Claimed at 20:06:15 on Friday in London: 3 h 53 min 45 s of Friday are left. The hand-off on
    // Saturday and the merge on Sunday add nothing, so the latency is zero.
    expect(of("B02/S4")).toMatchObject({
      claimedAt: "2026-10-09T19:06:15Z",
      handedOffAt: "2026-10-10T17:39:55Z",
      mergedAt: "2026-10-11T02:47:04Z",
      latency: 0,
    });
    expect(of("B02/S4")?.occupancy).toBeCloseTo(14_025 / DAY, 12);
  });

  test("the spine PRs: no claim names their branch, so each runs from its first commit to its merge", () => {
    expect(spine).toEqual([
      {
        pull: 246,
        startedAt: "2026-10-11T03:15:36Z",
        endedAt: "2026-10-11T04:59:40Z",
        mergedAt: "2026-10-11T04:59:40Z",
        occupancy: 0,
      },
      {
        pull: 245,
        startedAt: "2026-10-09T20:28:26Z",
        endedAt: "2026-10-10T08:22:24Z",
        mergedAt: "2026-10-10T08:22:24Z",
        // 21:28:26 on Friday in London to midnight: 2 h 31 min 34 s.
        occupancy: expect.closeTo(9094 / DAY, 12),
      },
    ]);
  });

  test("six samples are a measured basis, with #245 inside their window and #246 after it", () => {
    const basis = basisOf(samples, spine);
    expect(basis.kind).toBe("measured");
    if (basis.kind !== "measured") return;
    expect(basis.pairs).toHaveLength(6);
    // Sessions: 1309 + 7043 + 2598 + 3862 + 3736 + 14 025 = 32 573 s; spine inside the window: 9094 s.
    expect(basis.overhead).toBeCloseTo(1 + 9094 / 32_573, 12);
    expect(basisOf(samples.slice(0, 5), spine)).toEqual({ kind: "prior" });
  });

  test("as of a date, later merges are left out, by the London date of the merge", () => {
    const friday = mergedBy(records, "2026-10-09");
    expect(friday.sessions.map((one) => one.session)).toEqual(["B01/S1"]);
    expect(friday.spine).toEqual([]);
    const saturday = mergedBy(records, "2026-10-10");
    expect(saturday.sessions.map((one) => one.session)).toEqual([
      "B02/S3",
      "B02/S2",
      "B02/S1",
      "B01/S2",
      "B01/S1",
    ]);
    expect(saturday.spine.map((one) => one.pull.number)).toEqual([245]);
    expect(mergedBy(records, "2026-10-11").sessions).toHaveLength(6);
    expect(saturday.tickets).toEqual(records.tickets);
    // 23:30Z on the 9th is 00:30 on the 10th in London.
    const late = {
      ...records,
      sessions: [
        { session: "B09/S1", pull: pullOf({ mergedAt: "2026-10-09T23:30:00Z" }), issue: null },
      ],
    };
    expect(mergedBy(late, "2026-10-09").sessions).toEqual([]);
    expect(mergedBy(late, "2026-10-10").sessions).toHaveLength(1);
  });
});

describe("one session's sample", () => {
  const sample = (pull: Pull, issue: Issue | null) =>
    sessionSample({ session: "B09/S1", pull, issue });

  test("the claim is the first comment that starts `started by ` and names the PR's branch, else the first that starts so", () => {
    const issue = issueOf(
      // Quotes the words and names the branch, and does not start with them: not a claim.
      ["2026-10-12T07:00:00Z", "Board note: not started by anyone yet; branch `alex/b09-s1-work`"],
      // Claims that name a longer branch, at either end.
      ["2026-10-12T08:00:00Z", "started by a runtime on lane a, branch `alex/b09-s1-work-earlier`"],
      ["2026-10-12T09:00:00Z", "started by a runtime on lane a, branch `x-alex/b09-s1-work`"],
      ["2026-10-12T10:00:00Z", "started by a runtime on lane a, branch `alex/b09-s1-work`"],
      ["2026-10-12T11:00:00Z", "started by a runtime on lane a, branch `alex/b09-s1-work` again"],
      ["2026-10-12T16:00:00Z", "## Hand-off — B09/S1 (PR #7)\n\nDone."],
      ["2026-10-13T16:00:00Z", "## Hand-off — B09/S1 again"],
    );
    expect(sample(pullOf(), issue)).toMatchObject({
      claimedAt: "2026-10-12T10:00:00Z",
      handedOffAt: "2026-10-12T16:00:00Z",
      // 10:00Z → 16:00Z is 6 h; then 7 h of Monday in London, Tuesday, and 13 h of Wednesday.
      occupancy: 6 / 24,
      latency: expect.closeTo(44 / 24, 12),
    });
    expect(sample(pullOf({ headRefName: "alex/another" }), issue)).toMatchObject({
      claimedAt: "2026-10-12T08:00:00Z",
    });
  });

  test("a branch is named when a sentence ends on it, and not when a dot carries the name on", () => {
    const handed: [string, string] = ["2026-10-12T16:00:00Z", "## Hand-off"];
    const claimedAt = (body: string) => {
      const result = sample(
        pullOf(),
        issueOf(
          ["2026-10-12T08:00:00Z", "started by a runtime, branch alex/other"],
          ["2026-10-12T10:00:00Z", body],
          handed,
        ),
      );
      return "reason" in result ? result.reason : result.claimedAt;
    };
    const named = "2026-10-12T10:00:00Z";
    const fallback = "2026-10-12T08:00:00Z";
    expect(claimedAt("started by a runtime, branch alex/b09-s1-work.")).toBe(named);
    expect(claimedAt("started by a runtime, branch alex/b09-s1-work. On lane a.")).toBe(named);
    expect(claimedAt("started by a runtime, branch alex/b09-s1-work, lane a")).toBe(named);
    expect(claimedAt("started by a runtime, branch alex/b09-s1-work.2")).toBe(fallback);
    expect(claimedAt("started by a runtime, branch alex/b09-s1-work/again")).toBe(fallback);
    // git itself refuses a branch name that ends in a full stop, and takes one with a dot inside.
    const directory = mkdtempSync(join(tmpdir(), "sumdoor-forecast-"));
    temporary.push(directory);
    const git = commandIn(directory);
    expect(() => git("git", ["check-ref-format", "--branch", "alex/b09-s1-work."])).toThrow(
      "'alex/b09-s1-work.' is not a valid branch name",
    );
    expect(git("git", ["check-ref-format", "--branch", "alex/b09-s1-work.2"])).toBe(
      "alex/b09-s1-work.2\n",
    );
  });

  test("measure() lists a merged session that gave no sample beside the samples of the others", () => {
    const claimed: [string, string] = ["2026-10-12T10:00:00Z", "started by a runtime"];
    const handed: [string, string] = ["2026-10-12T16:00:00Z", "## Hand-off"];
    const measured = measure({
      sessions: [
        { session: "B09/S1", pull: pullOf(), issue: issueOf(claimed, handed) },
        { session: "B09/S2", pull: pullOf({ number: 8 }), issue: issueOf(claimed) },
        { session: "B09/S3", pull: pullOf({ number: 9, body: "No issue" }), issue: null },
      ],
      spine: [],
      tickets: [],
    });
    expect(measured.samples.map((one) => one.session)).toEqual(["B09/S1"]);
    expect(measured.unsampled).toEqual([
      { session: "B09/S2", pull: 8, reason: "issue #70 has no `## Hand-off` comment" },
      { session: "B09/S3", pull: 9, reason: 'the first line of PR #9 is not "Part of #<issue>"' },
    ]);
  });

  test("a session with no claim, no hand-off or no issue gives no sample and says why", () => {
    const handed: [string, string] = ["2026-10-12T16:00:00Z", "## Hand-off"];
    const claimed: [string, string] = [
      "2026-10-12T10:00:00Z",
      "started by a runtime, branch `alex/b09-s1-work`",
    ];
    expect(sample(pullOf(), issueOf(handed))).toEqual({
      session: "B09/S1",
      pull: 7,
      reason: "issue #70 has no `started by` comment",
    });
    expect(
      sample(pullOf(), issueOf(claimed, ["2026-10-12T16:00:00Z", "Notes\n## Hand-off"])),
    ).toEqual({
      session: "B09/S1",
      pull: 7,
      reason: "issue #70 has no `## Hand-off` comment",
    });
    expect(sample(pullOf({ body: "Closes nothing" }), null)).toEqual({
      session: "B09/S1",
      pull: 7,
      reason: 'the first line of PR #7 is not "Part of #<issue>"',
    });
  });

  test("timestamps out of order give no sample; one that is no timestamp is an error", () => {
    const claimed: [string, string] = ["2026-10-12T10:00:00Z", "started by a runtime"];
    expect(sample(pullOf(), issueOf(claimed, ["2026-10-12T09:00:00Z", "## Hand-off"]))).toEqual({
      session: "B09/S1",
      pull: 7,
      reason:
        "its claim (2026-10-12T10:00:00Z), hand-off (2026-10-12T09:00:00Z) and merge (2026-10-14T12:00:00Z) are out of order",
    });
    expect(
      sample(
        pullOf({ mergedAt: "2026-10-12T11:00:00Z" }),
        issueOf(claimed, ["2026-10-12T12:00:00Z", "## Hand-off"]),
      ),
    ).toMatchObject({ reason: expect.stringContaining("are out of order") });
    expect(() =>
      sample(
        pullOf({ mergedAt: "yesterday" }),
        issueOf(claimed, ["2026-10-12T12:00:00Z", "## Hand-off"]),
      ),
    ).toThrow('B09/S1 (#7): "yesterday" is not a timestamp');
  });
});

describe("a spine PR's slot time", () => {
  const pull = pullOf({ number: 8, title: "S0 — a spine PR", headRefName: "alex/s0-work" });

  test("it runs from the claim naming its branch to its own hand-off comment", () => {
    const issue = issueOf(
      ["2026-10-12T08:00:00Z", "started by a runtime, branch `alex/s0-work-before`"],
      ["2026-10-12T09:00:00Z", "started by a runtime, branch `alex/s0-work` (spine PR)"],
    );
    const handed = pullOf({
      ...pull,
      comments: [
        { createdAt: "2026-10-12T12:00:00Z", body: "## Hardening 1" },
        { createdAt: "2026-10-12T15:00:00Z", body: "## Hand-off — S0 (PR #8)" },
      ],
    });
    expect(spineSample({ pull: handed, issue })).toEqual({
      pull: 8,
      startedAt: "2026-10-12T09:00:00Z",
      endedAt: "2026-10-12T15:00:00Z",
      mergedAt: "2026-10-14T12:00:00Z",
      occupancy: 6 / 24,
    });
  });

  test("without them it runs from its first commit to its merge", () => {
    const other = issueOf(["2026-10-12T08:00:00Z", "started by a runtime, branch `alex/s0-other`"]);
    for (const issue of [other, null]) {
      expect(spineSample({ pull, issue })).toMatchObject({
        startedAt: "2026-10-12T10:00:00Z",
        endedAt: "2026-10-14T12:00:00Z",
        // 11:00 on Monday in London to 13:00 on Wednesday: 13 h, a day, 13 h.
        occupancy: expect.closeTo(50 / 24, 12),
      });
    }
  });

  test("a hand-off comment after its merge does not end it: it runs to its merge", () => {
    const late = pullOf({
      ...pull,
      comments: [{ createdAt: "2026-10-15T12:00:00Z", body: "## Hand-off — S0 (PR #8)" }],
    });
    expect(spineSample({ pull: late, issue: null })).toEqual(spineSample({ pull, issue: null }));
    expect(spineSample({ pull: late, issue: null }).endedAt).toBe("2026-10-14T12:00:00Z");
  });

  test("a PR with nothing to start from, or one that ends before it starts, is an error", () => {
    expect(() => spineSample({ pull: { ...pull, firstCommitAt: null }, issue: null })).toThrow(
      "PR #8 has neither a `started by` comment nor a commit",
    );
    expect(() =>
      spineSample({ pull: { ...pull, firstCommitAt: "2026-10-15T00:00:00Z" }, issue: null }),
    ).toThrow("PR #8 ends (2026-10-14T12:00:00Z) before it starts (2026-10-15T00:00:00Z)");
  });
});

describe("the basis", () => {
  test("the prior is used below six samples and the measured set from six", () => {
    expect(MEASURED_FROM).toBe(6);
    const five = [1, 2, 3, 4, 5].map((index) => sampleOf(index));
    expect(basisOf(five, [])).toEqual({ kind: "prior" });
    expect(basisOf([...five, sampleOf(6)], [])).toEqual({
      kind: "measured",
      pairs: [1, 2, 3, 4, 5, 6].map((index) => ({ occupancy: index, latency: index / 10 })),
      overhead: 1,
    });
  });

  test("only the latest 20 by merge time are used once more exist", () => {
    expect(LATEST).toBe(20);
    const numbers = Array.from({ length: 25 }, (_, index) => index + 1);
    // Given newest first, as the log lists them.
    const samples = [...numbers].reverse().map((index) => sampleOf(index));
    expect(samplesInUse(samples).map((sample) => sample.pull)).toEqual(numbers.slice(5));
    const basis = basisOf(samples, []);
    expect(basis.kind === "measured" ? basis.pairs.map((pair) => pair.occupancy) : []).toEqual(
      numbers.slice(5),
    );
    expect(samplesInUse(samples.slice(0, 19))).toHaveLength(19);
  });

  test("the overhead factor is 1 + spine time over session occupancy, inside the samples' window", () => {
    const used = [
      sampleOf(1, {
        claimedAt: "2026-10-12T09:00:00Z",
        mergedAt: "2026-10-13T09:00:00Z",
        occupancy: 0.5,
      }),
      sampleOf(2, {
        claimedAt: "2026-10-13T09:00:00Z",
        mergedAt: "2026-10-15T09:00:00Z",
        occupancy: 1.5,
      }),
    ];
    const spine = (pull: number, mergedAt: string, occupancy: number) => ({
      pull,
      startedAt: mergedAt,
      endedAt: mergedAt,
      mergedAt,
      occupancy,
    });
    // Sessions: 0.5 + 1.5 = 2. Spine merged inside 12 Oct 09:00 → 15 Oct 09:00: 0.25 + 0.75 = 1.
    expect(
      overheadFactor(used, used, [
        spine(10, "2026-10-12T08:59:59Z", 8),
        spine(11, "2026-10-12T09:00:00Z", 0.25),
        spine(12, "2026-10-15T09:00:00Z", 0.75),
        spine(13, "2026-10-15T09:00:01Z", 8),
      ]),
    ).toBe(1.5);
    expect(overheadFactor(used, used, [])).toBe(1);
    const idle = used.map((sample) => ({ ...sample, occupancy: 0 }));
    expect(overheadFactor(idle, idle, [spine(11, "2026-10-13T09:00:00Z", 0.25)])).toBe(1);
  });

  test("past 20 samples both sums run over the PRs merged in the window of the 20 in use", () => {
    const monday = (time: string) => `2026-10-12T${time}:00Z`;
    // Twenty in use: nineteen claimed at 10:00 and merged from 12:01, and one claimed at 08:00 that
    // merges last, on Thursday. The window is Monday 08:00 → Thursday 17:00.
    const late = sampleOf(20, {
      claimedAt: monday("08:00"),
      mergedAt: "2026-10-15T17:00:00Z",
      occupancy: 1,
    });
    const nineteen = Array.from({ length: 19 }, (_, index) =>
      sampleOf(index + 1, {
        claimedAt: monday("10:00"),
        mergedAt: monday(`12:${String(index + 1).padStart(2, "0")}`),
        occupancy: 1,
      }),
    );
    // Two older ones, out of use: merged at 09:00, inside the window, and at 07:30, before it.
    const inside = sampleOf(21, {
      claimedAt: monday("07:00"),
      mergedAt: monday("09:00"),
      occupancy: 4,
    });
    const before = sampleOf(22, {
      claimedAt: monday("06:00"),
      mergedAt: monday("07:30"),
      occupancy: 100,
    });
    const samples = [late, ...nineteen, inside, before];
    expect(samplesInUse(samples).map((sample) => sample.pull)).toEqual([
      ...nineteen.map((sample) => sample.pull),
      20,
    ]);
    const spine = (pull: number, startedAt: string, mergedAt: string, occupancy: number) => ({
      pull,
      startedAt,
      endedAt: mergedAt,
      mergedAt,
      occupancy,
    });
    const basis = basisOf(samples, [
      // Merged after the oldest sample's claim and before the window opens: not counted.
      spine(90, monday("06:30"), monday("07:45"), 50),
      // Started before the window, merged inside it: counted, 6.
      spine(91, monday("06:00"), "2026-10-13T10:00:00Z", 6),
      // Started inside the window, merged after it: not counted.
      spine(92, "2026-10-14T10:00:00Z", "2026-10-16T10:00:00Z", 70),
    ]);
    // Sessions merged in the window: 20 × 1 + 4 = 24. Spine merged in it: 6. 1 + 6 / 24.
    expect(basis).toMatchObject({ kind: "measured", overhead: 1.25 });
    expect(basis.kind === "measured" ? basis.pairs : []).toHaveLength(20);
  });
});

describe("ticket states", () => {
  test("a ticket's code is its title before the dash; open ones and ones with no issue are told apart", () => {
    const tickets = [
      { number: 1, title: "T1 — closed", state: "CLOSED" },
      { number: 2, title: "T2 — open — with a second dash", state: "OPEN" },
      { number: 3, title: "R18 — open", state: "OPEN" },
      { number: 4, title: "P1 without a dash", state: "OPEN" },
      { number: 5, title: "G4 — closed, then filed again", state: "CLOSED" },
      { number: 6, title: "G4 — open", state: "OPEN" },
    ];
    expect(ticketStates(tickets, ["T1", "T2", "R18", "R1", "P1", "G4"])).toEqual({
      open: ["T2", "R18", "G4"],
      unknown: ["R1", "P1"],
    });
  });
});

describe("the readers", () => {
  test("a command that exits non-zero is an error with its stderr, and one that cannot start an error naming it", () => {
    const directory = mkdtempSync(join(tmpdir(), "sumdoor-forecast-"));
    temporary.push(directory);
    const run = commandIn(directory);
    expect(run("git", ["--version"])).toStartWith("git version");
    expect(() => run("git", ["log", "origin/main", "--format=%s"])).toThrow(
      /^git log origin\/main --format=%s exited 128: fatal: not a git repository/,
    );
    expect(() => run("sumdoor-no-such-command", ["x"])).toThrow(/^sumdoor-no-such-command x: /);
  });

  test("a failed git or gh call fails the read, whichever call it is", () => {
    const answers = recorded();
    for (const line of Object.keys(answers)) {
      const { [line]: _dropped, ...rest } = answers;
      expect(() => readRecords(replay(rest))).toThrow(`${line} exited 1: not recorded`);
    }
  });

  test("output that is not JSON, an unmerged PR, a missing field, and a list or an object of the wrong kind are errors naming the command", () => {
    const answers = recorded();
    const pull =
      "gh pr view 236 -R comonadhq/sumdoor --json number,title,body,headRefName,mergedAt,comments,commits";
    const issue = "gh issue view 178 -R comonadhq/sumdoor --json number,comments";
    const tickets =
      "gh issue list -R comonadhq/sumdoor --label wayfinder:task --state all --limit 1000 --json number,title,state";
    const withAnswer = (line: string, answer: unknown) => () =>
      readRecords(replay({ ...answers, [line]: answer }));
    expect(withAnswer(pull, "<html>")).toThrow(`${pull} did not print JSON: `);
    expect(
      withAnswer(pull, {
        title: "x",
        body: "",
        headRefName: "b",
        mergedAt: null,
        comments: [],
        commits: [],
      }),
    ).toThrow(`${pull}: PR #236 is on origin/main's log and GitHub reports it unmerged`);
    expect(
      withAnswer(pull, {
        title: "x",
        body: "",
        mergedAt: "2026-10-09T21:21:06Z",
        comments: [],
        commits: [],
      }),
    ).toThrow(`${pull}: headRefName is not a string`);
    expect(withAnswer(pull, [])).toThrow(`${pull}: not an object`);
    expect(
      withAnswer(issue, { number: 178, comments: [{ createdAt: "2026-10-08T21:26:22Z" }] }),
    ).toThrow(`${issue}: comments[0]: body is not a string`);
    expect(withAnswer(issue, { number: 178 })).toThrow(`${issue}: comments is not a list`);
    expect(withAnswer(tickets, { number: 1 })).toThrow(`${tickets}: not a list`);
    expect(withAnswer(tickets, [{ title: "T1 — x", state: "OPEN" }])).toThrow(
      `${tickets}: [0] is not an issue`,
    );
  });

  test("a PR with no commit listed has no first commit time", () => {
    const answers = recorded();
    const pull =
      "gh pr view 245 -R comonadhq/sumdoor --json number,title,body,headRefName,mergedAt,comments,commits";
    const recordedPull = answers[pull];
    if (typeof recordedPull !== "object" || recordedPull === null)
      throw new Error("no recorded PR #245");
    const records = readRecords(replay({ ...answers, [pull]: { ...recordedPull, commits: [] } }));
    expect(records.spine.find((one) => one.pull.number === 245)?.pull.firstCommitAt).toBeNull();
  });
});
