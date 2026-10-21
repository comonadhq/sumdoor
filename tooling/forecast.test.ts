import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  basisText,
  buildReport,
  type Edges,
  edgesOf,
  type MilestoneLine,
  main,
  parseArguments,
  type Report,
  readGraphOf,
  renderReport,
  rewriteForecastColumn,
  TOLERANCE,
} from "./forecast";
import { addDays, isWorkingDay, workingDaysBetween } from "./forecast/calendar";
import { type Graph, parseMilestones, readGraph } from "./forecast/graph";
import { type Records, type Run, readRecords } from "./forecast/samples";
import { RUNS, SEED } from "./forecast/schedule";

const ROOT = resolve(import.meta.dir, "..");
const FIXTURES = join(import.meta.dir, "forecast/fixtures");
const SECTION_4 = readFileSync(join(FIXTURES, "programme-section-4.md"), "utf8");

function frozenGraph(): Graph {
  const parsed: unknown = JSON.parse(readFileSync(join(FIXTURES, "graph-2026-10-12.json"), "utf8"));
  return readGraph(parsed);
}

/** A `Run` that answers `git` and `gh` from what was recorded on 2026-10-12. */
function recordedRun(calls: string[] = []): Run {
  const parsed: unknown = JSON.parse(
    readFileSync(join(FIXTURES, "records-2026-10-12.json"), "utf8"),
  );
  const answers = new Map(
    Object.entries(typeof parsed === "object" && parsed !== null ? parsed : {}),
  );
  return (command, args) => {
    const line = [command, ...args].join(" ");
    calls.push(line);
    const answer: unknown = answers.get(line);
    if (answer === undefined) throw new Error(`${line} exited 1: not recorded`);
    return typeof answer === "string" ? answer : JSON.stringify(answer);
  };
}

/** The records of 2026-10-12, with one issue per ticket code given: its state is OPEN unless listed closed. */
function recordedWith(tickets: string[], closed: string[] = []): Records {
  return {
    ...readRecords(recordedRun()),
    tickets: tickets.map((code, index) => ({
      number: index + 1,
      title: `${code} — a ticket`,
      state: closed.includes(code) ? "CLOSED" : "OPEN",
    })),
  };
}

const line = (id: string, change: Partial<MilestoneLine> = {}): MilestoneLine => ({
  id,
  commitment: "2026-11-02",
  reached: false,
  p50: "2026-10-28",
  p85: "2026-11-02",
  chain: "B03 → B04/S1–S5",
  distance: 0,
  outside: null,
  ...change,
});

const temporary: string[] = [];
afterAll(() => {
  for (const directory of temporary) rmSync(directory, { recursive: true, force: true });
});

function forecastCommand(args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, [join(import.meta.dir, "forecast.ts"), ...args], {
    encoding: "utf8",
    env,
  });
}

describe("bun run forecast: its arguments", () => {
  test("the root script `forecast` runs this file's command", () => {
    const manifest: unknown = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    const scripts =
      typeof manifest === "object" && manifest !== null && "scripts" in manifest
        ? manifest.scripts
        : null;
    expect(scripts).toMatchObject({ forecast: "bun tooling/forecast.ts" });
  });

  test("no argument is a text report as of today", () => {
    expect(parseArguments([])).toEqual({ asOf: null, json: false, graph: false, write: false });
  });

  test("--as-of takes a date; --json, --write and --graph are switches", () => {
    expect(parseArguments(["--as-of", "2026-10-12", "--json", "--write"])).toEqual({
      asOf: "2026-10-12",
      json: true,
      graph: false,
      write: true,
    });
    expect(parseArguments(["--graph"])).toEqual({
      asOf: null,
      json: false,
      graph: true,
      write: false,
    });
  });

  test("an unknown argument, a missing or impossible date, and --graph with company are errors", () => {
    expect(() => parseArguments(["--verbose"])).toThrow('unknown argument "--verbose"');
    expect(() => parseArguments(["2026-10-12"])).toThrow('unknown argument "2026-10-12"');
    expect(() => parseArguments(["--as-of=2026-10-12"])).toThrow(
      'unknown argument "--as-of=2026-10-12"',
    );
    expect(() => parseArguments(["--as-of"])).toThrow("--as-of needs a date (YYYY-MM-DD)");
    expect(() => parseArguments(["--as-of", "2026-02-30"])).toThrow(
      '"2026-02-30" is not a calendar date',
    );
    expect(() => parseArguments(["--as-of", "tomorrow"])).toThrow(
      '"tomorrow" is not a calendar date',
    );
    expect(() => parseArguments(["--as-of", "2028-01-03"])).toThrow(
      "--as-of 2028-01-03 is outside the working calendar (2026-01-01 to 2027-12-31)",
    );
    expect(() => parseArguments(["--as-of", "2025-12-31"])).toThrow(
      "--as-of 2025-12-31 is outside the working calendar (2026-01-01 to 2027-12-31)",
    );
    expect(parseArguments(["--as-of", "2027-12-31"]).asOf).toBe("2027-12-31");
    expect(() => parseArguments(["--graph", "--json"])).toThrow("--graph takes no other argument");
  });

  test("the command exits 1 with the message on stderr, and prints nothing, on an unknown argument", () => {
    const run = forecastCommand(["--verbose"]);
    expect([run.status, run.stdout, run.stderr]).toEqual([1, "", 'unknown argument "--verbose"\n']);
  }, 60_000);

  test("--graph prints the graph of the live documents and exits 0 without git or gh", () => {
    const empty = mkdtempSync(join(tmpdir(), "nech-forecast-path-"));
    temporary.push(empty);
    const run = forecastCommand(["--graph"], { ...process.env, PATH: empty });
    expect([run.status, run.stderr]).toEqual([0, ""]);
    const printed: unknown = JSON.parse(run.stdout);
    expect(readGraph(printed)).toEqual(readGraphOf(edgesOf(ROOT).read));
  }, 60_000);

  test("a git or gh call that fails ends the run with exit 1: no forecast is printed from the prior instead", () => {
    const empty = mkdtempSync(join(tmpdir(), "nech-forecast-path-"));
    temporary.push(empty);
    const run = forecastCommand(["--as-of", "2026-10-12"], { ...process.env, PATH: empty });
    expect([run.status, run.stdout]).toEqual([1, ""]);
    expect(run.stderr).toStartWith("git log origin/main --format=%s: ");
  }, 60_000);
});

describe("the modules that take the documents and the records as data", () => {
  test("calendar.ts, graph.ts, schedule.ts and markdown.ts import only one another and name no file, clock, process or network call", () => {
    for (const name of ["forecast/calendar", "forecast/graph", "forecast/schedule", "markdown"]) {
      const source = readFileSync(join(import.meta.dir, `${name}.ts`), "utf8");
      const imported = [...source.matchAll(/\bfrom "([^"]+)"/g)].map((match) => match[1] ?? "");
      expect([
        name,
        imported.filter(
          (path) => !/^(?:\.\/(?:calendar|graph|schedule)|\.\.\/markdown)$/.test(path),
        ),
      ]).toEqual([name, []]);
      const reaches = /\b(?:Date\.now|new Date\(\)|process\.|Bun\.|fetch\(|require\(|import\()/g;
      expect([name, source.match(reaches)]).toEqual([name, null]);
    }
  });
});

describe("bun run forecast: the command on recorded answers", () => {
  const PROGRAMME = "docs/product/programme.md";
  const STALE = "Forecast column: as of 2000-01-01, a line no run writes.";
  /** The live documents, their `Forecast column:` line replaced, so a write always has a line to change. */
  const documents = (path: string) => {
    const text = readFileSync(join(ROOT, path), "utf8");
    return path === PROGRAMME ? text.replace(/^Forecast column:.*$/m, STALE) : text;
  };
  /** Runs the command at a clock time on the recorded answers; what it printed, wrote and ran. */
  function command(args: string[], clock: string, read: Edges["read"] = documents) {
    const printed: string[] = [];
    const written = new Map<string, string>();
    const calls: string[] = [];
    const edges: Edges = {
      run: recordedRun(calls),
      now: () => Date.parse(clock),
      read,
      write: (path, text) => {
        written.set(path, text);
      },
      print: (text) => {
        printed.push(text);
      },
    };
    main(args, edges);
    return { printed, written, calls };
  }
  // 00:30 on Tuesday 13 October in London, still the 12th in UTC.
  const CLOCK = "2026-10-12T23:30:00Z";
  const graph = readGraphOf(documents);
  const records = readRecords(recordedRun());

  test("--json prints the report as one JSON object, as of the date --as-of gives, and writes nothing", () => {
    const { printed, written } = command(["--as-of", "2026-10-12", "--json"], CLOCK);
    expect(printed).toHaveLength(1);
    expect(printed[0]).toBe(
      `${JSON.stringify(buildReport(graph, records, "2026-10-12"), null, 2)}\n`,
    );
    const report: unknown = JSON.parse(printed[0] ?? "");
    expect(report).toMatchObject({
      asOf: "2026-10-12",
      basis: "measured, 6 samples, overhead ×1.28",
    });
    expect(written.size).toBe(0);
  }, 60_000);

  test("without --as-of the report is as of today's London date, and without --json it is text", () => {
    const { printed, written } = command([], CLOCK);
    expect(printed).toEqual([renderReport(buildReport(graph, records, "2026-10-13"))]);
    expect(printed[0]).toStartWith("Milestone forecast as of 2026-10-13 — measured, 6 samples");
    expect(written.size).toBe(0);
  }, 60_000);

  test("--as-of an earlier date leaves the later merges out: the prior", () => {
    const { printed } = command(["--as-of", "2026-10-09"], CLOCK);
    expect(printed).toHaveLength(1);
    expect(printed[0]).toStartWith("Milestone forecast as of 2026-10-09 — prior — 2,000 runs");
  }, 60_000);

  test("--write restates §4's Forecast column in programme.md and still prints the report", () => {
    const { printed, written } = command(["--as-of", "2026-10-12", "--write"], CLOCK);
    const report = buildReport(graph, records, "2026-10-12");
    expect(printed).toEqual([renderReport(report)]);
    expect([...written.keys()]).toEqual([PROGRAMME]);
    const text = written.get(PROGRAMME) ?? "";
    expect(text).toBe(rewriteForecastColumn(documents(PROGRAMME), report));
    expect(text).not.toContain(STALE);
    expect(text).toContain(
      "\nForecast column: as of 2026-10-12, measured, 6 samples, overhead ×1.28 — written by `bun run forecast --write`.\n",
    );
    for (const one of report.milestones) {
      expect(text).toContain(`| ${one.p50} · ${one.p85}`);
    }
  }, 60_000);

  test("a forecast outside the tolerance is printed like any other: the command does not fail on it", () => {
    // Every commitment moved to the calendar's last day: each P85 is then 5 or more working days before.
    const far = (path: string) =>
      path === PROGRAMME
        ? documents(path).replace(
            /^(\| \*\*M\d+ — [^|]*\|[^|]*\|[^|]*?)\d{4}-\d{2}-\d{2}/gm,
            "$12027-12-31",
          )
        : documents(path);
    const milestones = parseMilestones(far(PROGRAMME));
    expect(milestones.length).toBeGreaterThan(0);
    expect(milestones.map((one) => one.commitment)).toEqual(milestones.map(() => "2027-12-31"));
    const { printed } = command(["--as-of", "2026-10-12"], CLOCK, far);
    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain("\nAdvisory, never a gate (DZ-83).\n");
    expect(printed[0]?.match(/ — outside the tolerance \(5 or more before\)$/gm)).toHaveLength(
      milestones.length,
    );
  }, 60_000);

  test("--graph prints the graph and runs neither git nor gh", () => {
    const { printed, written, calls } = command(["--graph"], CLOCK);
    expect(printed).toEqual([`${JSON.stringify(graph, null, 2)}\n`]);
    expect([calls, written.size]).toEqual([[], 0]);
  });

  test("a report reads git first, then gh, and nothing else", () => {
    const { calls } = command(["--as-of", "2026-10-09"], CLOCK);
    expect(calls[0]).toBe("git log origin/main --format=%s");
    expect(calls.slice(1).every((line) => line.startsWith("gh "))).toBe(true);
    expect(calls.length).toBeGreaterThan(1);
  }, 60_000);

  test("the command's own edges read and write under the root it is given", () => {
    const root = mkdtempSync(join(tmpdir(), "nech-forecast-edges-"));
    temporary.push(root);
    const edges = edgesOf(root);
    writeFileSync(join(root, "plan.md"), "before\n");
    expect(edges.read("plan.md")).toBe("before\n");
    edges.write("plan.md", "after\n");
    expect(readFileSync(join(root, "plan.md"), "utf8")).toBe("after\n");
    expect(Math.abs(edges.now() - Date.now())).toBeLessThan(60_000);
    expect(edges.run("git", ["--version"])).toStartWith("git version");
    expect(() => edges.run("git", ["log", "origin/main", "--format=%s"])).toThrow(
      "git log origin/main --format=%s exited 128",
    );
  });
});

describe("the report", () => {
  const graph = frozenGraph();
  const codes = graph.tickets.map((ticket) => ticket.code);
  const records = recordedWith(
    codes.filter((code) => code !== "R18"),
    ["R13", "G10"],
  );

  const report = buildReport(graph, records, "2026-10-12");

  test("as of 2026-10-12 the six merged sessions make a measured basis", () => {
    expect(report).toMatchObject({
      asOf: "2026-10-12",
      basis: "measured, 6 samples, overhead ×1.28",
      runs: RUNS,
      seed: SEED,
      unsampled: [],
      unknownTickets: ["R18"],
    });
    expect(report.samples.map((sample) => [sample.session, sample.used])).toEqual([
      ["B02/S4", true],
      ["B02/S3", true],
      ["B02/S2", true],
      ["B02/S1", true],
      ["B01/S2", true],
      ["B01/S1", true],
    ]);
    expect(report.spine.map((one) => one.pull)).toEqual([246, 245]);
    expect(report.milestones.map((one) => one.id)).toEqual(graph.milestones.map((one) => one.id));
    for (const one of report.milestones) {
      expect(one.reached).toBe(false);
      expect([one.p50, one.p85, one.chain].every((value) => typeof value === "string")).toBe(true);
      expect((one.p50 ?? "") <= (one.p85 ?? "")).toBe(true);
    }
    // B01 and B02 have merged, so no chain starts with them.
    expect(report.milestones[0]?.chain?.startsWith("B0")).toBe(true);
    expect(report.milestones.some((one) => /\bB0[12]\b/.test(one.chain ?? ""))).toBe(false);
  });

  test("need-by dates cover the open tickets only, earliest first, undated ones last", () => {
    const listed = report.needBy.map((one) => one.ticket);
    expect(listed).not.toContain("R13");
    expect(listed).not.toContain("G10");
    expect(listed).not.toContain("R18");
    expect([...listed].sort()).toEqual(
      codes.filter((code) => !["R13", "G10", "R18"].includes(code)).sort(),
    );
    const dates = report.needBy.flatMap((one) => (one.date === null ? [] : [one.date]));
    expect(dates).toEqual([...dates].sort());
    expect(report.needBy.slice(dates.length)).toEqual([
      { ticket: "T2", date: null, session: null, note: "every session it gates has merged" },
      { ticket: "T26", date: null, session: null, note: "gates no session inside the forecast" },
    ]);
    expect(report.needBy[0]).toEqual({
      ticket: "T5",
      date: "2026-10-12",
      session: "B04/S1",
      note: null,
    });
  });

  test("the same seed gives the same report, the whole JSON, and another seed another", () => {
    const first = JSON.stringify(report);
    expect(JSON.stringify(buildReport(graph, records, "2026-10-12"))).toBe(first);
    expect(JSON.stringify(buildReport(graph, records, "2026-10-12", { seed: 7 }))).not.toBe(first);
  }, 60_000);

  test("as of an earlier date the later merges are left out: one sample is the prior", () => {
    const report = buildReport(graph, records, "2026-10-09", { runs: 200 });
    expect(report.basis).toBe("prior");
    expect(report.runs).toBe(200);
    expect(report.samples.map((sample) => [sample.session, sample.used])).toEqual([
      ["B01/S1", false],
    ]);
    expect(report.spine).toEqual([]);
    // B01/S2 has not merged as of that day, so T2 still gates a session.
    expect(report.needBy.find((one) => one.ticket === "T2")).toEqual({
      ticket: "T2",
      date: "2026-10-09",
      session: "B01/S2",
      note: null,
    });
  });

  test("a merged session that gave no sample is listed with its reason and is still merged", () => {
    const [first, ...rest] = records.sessions;
    if (first === undefined || first.issue === null) throw new Error("the fixture has no session");
    const comments = first.issue.comments.filter((one) => !one.body.startsWith("## Hand-off"));
    const stripped: Records = {
      ...records,
      sessions: [{ ...first, issue: { ...first.issue, comments } }, ...rest],
    };
    const report = buildReport(graph, stripped, "2026-10-12", { runs: 20 });
    expect(report.unsampled).toEqual([
      { session: "B02/S4", pull: 243, reason: "issue #184 has no `## Hand-off` comment" },
    ]);
    expect(renderReport(report)).toContain(
      "Merged sessions that gave no sample\nB02/S4 (#243): issue #184 has no `## Hand-off` comment\n",
    );
    // Five samples are left, so the basis is the prior.
    expect(report.samples.map((sample) => sample.session)).toEqual([
      "B02/S3",
      "B02/S2",
      "B02/S1",
      "B01/S2",
      "B01/S1",
    ]);
    expect(report.basis).toBe("prior");
    // B02/S4 has merged all the same: nothing schedules it again.
    expect(report.milestones[0]?.chain).toBe("B04/S1–S5 → B06");
    expect(report.milestones.some((one) => /\bB0[12]\b/.test(one.chain ?? ""))).toBe(false);
  });

  test("a merged session of a block outside the forecast is a sample; one of no block is an error", () => {
    const [first] = records.sessions;
    if (first === undefined) throw new Error("the fixture has no session");
    const withSession = (session: string) => ({
      ...records,
      sessions: [...records.sessions, { ...first, session }],
    });
    expect(graph.outside).toEqual(["B35"]);
    const report = buildReport(graph, withSession("B35/S1"), "2026-10-12", { runs: 1 });
    expect(report.samples.map((sample) => sample.session)).toContain("B35/S1");
    // The seventh sample repeats B02/S4's 14 025 s: 1 + 9094 / (32 573 + 14 025) = 1.195….
    expect(report.basis).toBe("measured, 7 samples, overhead ×1.20");
    expect(() => buildReport(graph, withSession("B77/S1"), "2026-10-12", { runs: 1 })).toThrow(
      "the merged sessions: B77/S1 is not a session of the graph",
    );
  });

  test("the basis is named as it is written to §4", () => {
    expect(basisText({ kind: "prior" })).toBe("prior");
    expect(
      basisText({ kind: "measured", pairs: [{ occupancy: 1, latency: 0 }], overhead: 1.2792 }),
    ).toBe("measured, 1 samples, overhead ×1.28");
  });

  test("a P85 more than 2 working days after its commitment, or 5 or more before it, is marked", () => {
    expect(TOLERANCE).toEqual({ after: 2, before: 5 });
    const first = (commitment: string) =>
      buildReport(
        { ...graph, milestones: graph.milestones.map((one) => ({ ...one, commitment })) },
        records,
        "2026-10-09",
        { runs: 50 },
      ).milestones[0];
    const p85 = first("2026-11-02")?.p85 ?? "";
    /** The working day whose distance to the P85 is `distance`. */
    const at = (distance: number) => {
      for (let step = -30; step <= 30; step += 1) {
        const day = addDays(p85, step);
        if (isWorkingDay(day) && workingDaysBetween(day, p85) === distance) return day;
      }
      throw new Error(`no working day ${distance} from ${p85}`);
    };
    const marked = (distance: number) => {
      const one = first(at(distance));
      return [one?.p85, one?.distance, one?.outside];
    };
    expect(marked(0)).toEqual([p85, 0, null]);
    expect(marked(2)).toEqual([p85, 2, null]);
    expect(marked(3)).toEqual([p85, 3, "after"]);
    expect(marked(-4)).toEqual([p85, -4, null]);
    expect(marked(-5)).toEqual([p85, -5, "before"]);
  }, 60_000);
});

describe("the text report", () => {
  const report: Report = {
    asOf: "2026-10-12",
    basis: "prior",
    runs: 2000,
    seed: 20261008,
    milestones: [
      line("M0", { reached: true, p50: null, p85: null, chain: null, distance: null }),
      line("M1", { commitment: "2026-11-25", p50: "2026-11-18", p85: "2026-11-25" }),
      line("M2", { p85: "2026-11-05", distance: 3, outside: "after", chain: "B07 → B08" }),
      line("M3", { p85: "2026-10-26", distance: -5, outside: "before" }),
      line("M4", { p85: "2026-11-03", distance: 1 }),
      line("M5", { p85: "2026-10-30", distance: -1 }),
    ],
    needBy: [
      { ticket: "T5", date: "2026-10-16", session: "B04/S1", note: null },
      { ticket: "R18", date: "2027-01-08", session: "B27/S7", note: null },
      { ticket: "T2", date: null, session: null, note: "every session it gates has merged" },
    ],
    unsampled: [
      { session: "B03/S1", pull: 250, reason: "issue #185 has no `## Hand-off` comment" },
    ],
    unknownTickets: ["T30", "P13"],
    samples: [],
    spine: [],
  };

  test("header, milestones against their commitments, chains, need-by dates and what was left out", () => {
    expect(renderReport(report).split("\n")).toEqual([
      "Milestone forecast as of 2026-10-12 — prior — 2,000 runs, seed 20261008",
      "Advisory, never a gate (DZ-83).",
      "",
      "Milestone  Commitment  P50         P85         P85 against the commitment",
      "M0         2026-11-02  reached     reached     every session has merged",
      "M1         2026-11-25  2026-11-18  2026-11-25  on the day",
      "M2         2026-11-02  2026-10-28  2026-11-05  3 working days after — outside the tolerance (more than 2 after)",
      "M3         2026-11-02  2026-10-28  2026-10-26  5 working days before — outside the tolerance (5 or more before)",
      "M4         2026-11-02  2026-10-28  2026-11-03  1 working day after",
      "M5         2026-11-02  2026-10-28  2026-10-30  1 working day before",
      "",
      "Critical chain",
      "M1  B03 → B04/S1–S5",
      "M2  B07 → B08",
      "M3  B03 → B04/S1–S5",
      "M4  B03 → B04/S1–S5",
      "M5  B03 → B04/S1–S5",
      "",
      "Need-by per open ticket, earliest first",
      "2026-10-16  T5   before B04/S1",
      "2027-01-08  R18  before B27/S7",
      "—           T2   every session it gates has merged",
      "",
      "Merged sessions that gave no sample",
      "B03/S1 (#250): issue #185 has no `## Hand-off` comment",
      "",
      "Tickets the ledger names that have no issue",
      "T30, P13",
      "",
    ]);
    const apart = line("M1", {
      commitment: "2026-10-31",
      p85: "2026-10-30",
      distance: workingDaysBetween("2026-10-31", "2026-10-30"),
    });
    expect(apart.distance).toBe(0);
    expect(renderReport({ ...report, milestones: [apart] }).split("\n")[4]).toBe(
      "M1         2026-10-31  2026-10-28  2026-10-30  0 working days before",
    );
  });

  test("empty lists are said to be empty", () => {
    const empty = renderReport({
      ...report,
      milestones: [
        line("M0", { reached: true, p50: null, p85: null, chain: null, distance: null }),
      ],
      needBy: [],
      unsampled: [],
      unknownTickets: [],
    });
    expect(empty.split("\n").slice(5)).toEqual([
      "",
      "Critical chain",
      "none",
      "",
      "Need-by per open ticket, earliest first",
      "none",
      "",
      "Merged sessions that gave no sample",
      "none",
      "",
      "Tickets the ledger names that have no issue",
      "none",
      "",
    ]);
  });
});

describe("--write", () => {
  const dates: [id: string, p50: string, p85: string][] = [
    ["M0", "2026-10-29", "2026-11-03"],
    ["M1", "2026-11-19", "2026-11-26"],
    ["M2", "2026-12-08", "2026-12-17"],
    ["M3", "2026-12-17", "2027-01-04"],
    ["M4", "2027-01-12", "2027-01-27"],
    ["M5", "2027-01-26", "2027-02-15"],
    ["M6", "2027-02-15", "2027-03-09"],
  ];
  const report = {
    asOf: "2026-10-12",
    basis: "measured, 6 samples, overhead ×1.28",
    milestones: dates.map(([id, p50, p85]) => line(id, { p50, p85 })),
  };
  const forecastCell = (text: string, id: string) =>
    text
      .split("\n")
      .find((row) => row.startsWith(`| **${id} — `))
      ?.split(" | ")[3];

  test("on a copy of §4 it changes only the leading dates of each Forecast cell and the Forecast column line", () => {
    const before = SECTION_4.split("\n");
    const after = rewriteForecastColumn(SECTION_4, report).split("\n");
    expect(after).toHaveLength(before.length);
    const changed = after.flatMap((text, index) => (text === before[index] ? [] : [index]));
    expect(changed).toHaveLength(8);
    for (const index of changed.slice(0, 7)) {
      const [id = "", p50 = "", p85 = ""] = dates[changed.indexOf(index)] ?? [];
      const old = forecastCell(SECTION_4, id)?.slice(0, 23) ?? "";
      expect(old).toMatch(/^\d{4}-\d{2}-\d{2} · \d{4}-\d{2}-\d{2}$/);
      // Putting the old dates back gives the old row: nothing else on the line moved.
      expect(after[index]?.startsWith(`| **${id} — `)).toBe(true);
      expect(after[index]?.replace(`| ${p50} · ${p85}`, `| ${old}`)).toBe(before[index] ?? "");
    }
    expect(
      before[changed[7] ?? -1]?.startsWith("Forecast column: as of 2026-10-08, prior, pre-fold"),
    ).toBe(true);
    expect(after[changed[7] ?? -1]).toBe(
      "Forecast column: as of 2026-10-12, measured, 6 samples, overhead ×1.28 — written by `bun run forecast --write`.",
    );
  });

  test("M6's cell keeps its note, and the commitments are untouched", () => {
    const after = rewriteForecastColumn(SECTION_4, report);
    expect(forecastCell(SECTION_4, "M6")).toBe(
      "2027-02-11 · 2027-03-05 (sessions only; external gates bind)",
    );
    expect(forecastCell(after, "M6")).toBe(
      "2027-02-15 · 2027-03-09 (sessions only; external gates bind)",
    );
    expect(forecastCell(after, "M4")).toBe("2027-01-12 · 2027-01-27");
    expect(parseMilestones(after)).toEqual(parseMilestones(SECTION_4));
  });

  test("a milestone whose sessions have all merged keeps its cell", () => {
    const reached = {
      ...report,
      milestones: report.milestones.map((one) =>
        one.id === "M0" ? { ...one, reached: true, p50: null, p85: null } : one,
      ),
    };
    const after = rewriteForecastColumn(SECTION_4, reached);
    expect(forecastCell(after, "M0")).toBe("2026-10-28 · 2026-11-02");
    expect(forecastCell(after, "M1")).toBe("2026-11-19 · 2026-11-26");
  });

  test("writing twice with the same report changes nothing the second time", () => {
    const once = rewriteForecastColumn(SECTION_4, report);
    expect(rewriteForecastColumn(once, report)).toBe(once);
  });

  test("a milestone row and a `Forecast column:` line above §4 stay as they are", () => {
    // Another section's table, with its Forecast column in another place.
    const above = [
      "## 3. Another section",
      "",
      "| Milestone | Forecast (P50 · P85) | Date |",
      "|---|---|---|",
      "| **M0 — a row of another table** | 2026-01-05 · 2026-01-06 | 2026-11-02 |",
      "",
      "Forecast column: of another table.",
      "",
      "",
    ].join("\n");
    expect(rewriteForecastColumn(above + SECTION_4, report)).toBe(
      above + rewriteForecastColumn(SECTION_4, report),
    );
  });

  test("on the live programme.md it changes lines of §4 only, whatever §4 holds today", () => {
    const programme = readFileSync(join(ROOT, "docs/product/programme.md"), "utf8");
    const live = {
      asOf: "2027-06-03",
      basis: "measured, 20 samples, overhead ×1.11",
      milestones: parseMilestones(programme).map((one) =>
        line(one.id, { p50: "2027-06-01", p85: "2027-06-02" }),
      ),
    };
    const written =
      "Forecast column: as of 2027-06-03, measured, 20 samples, overhead ×1.11 — written by `bun run forecast --write`.";
    const before = programme.split("\n");
    const text = rewriteForecastColumn(programme, live);
    const after = text.split("\n");
    const from = before.indexOf("## 4. Milestones");
    const to = before.indexOf("## 5. Block ledger");
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    expect(after).toHaveLength(before.length);
    expect(after.slice(0, from + 1)).toEqual(before.slice(0, from + 1));
    expect(after.slice(to)).toEqual(before.slice(to));
    // Inside §4 a line either stayed or is a milestone row or the Forecast column line as written.
    for (const [index, row] of after.entries()) {
      if (row === before[index]) continue;
      const id = /^\| \*\*(M\d+) — /.exec(row)?.[1];
      if (id === undefined) expect(row).toBe(written);
      else expect(forecastCell(text, id)?.startsWith("2027-06-01 · 2027-06-02")).toBe(true);
    }
    expect(live.milestones.length).toBeGreaterThan(0);
    for (const one of live.milestones) {
      expect([one.id, forecastCell(text, one.id)?.slice(0, 23)]).toEqual([
        one.id,
        "2027-06-01 · 2027-06-02",
      ]);
    }
    expect(after.filter((row) => row.startsWith("Forecast column:"))).toEqual([written]);
  });

  test("a §4 it cannot restate is an error naming what is missing", () => {
    expect(() => rewriteForecastColumn("# Programme\n", report)).toThrow(
      'programme.md: expected one "## 4. Milestones" heading, found 0',
    );
    expect(() =>
      rewriteForecastColumn(SECTION_4.replace("Forecast (P50 · P85)", "Forecast"), report),
    ).toThrow("programme.md §4: no Forecast (P50 · P85) column");
    expect(() => rewriteForecastColumn(SECTION_4, { ...report, milestones: [line("M9")] })).toThrow(
      "programme.md §4: no row for M9",
    );
    expect(() =>
      rewriteForecastColumn(SECTION_4.replace("2026-10-28 · 2026-11-02", "to be forecast"), report),
    ).toThrow('§4 M0 Forecast: "to be forecast" does not start with two dates');
    expect(() =>
      rewriteForecastColumn(SECTION_4.replace("Forecast column:", "Forecast note:"), report),
    ).toThrow('programme.md §4: expected one "Forecast column:" line, found 0');
  });

  test("a second `## 4. Milestones` heading, or a second `Forecast column:` line in §4, is an error", () => {
    expect(() => rewriteForecastColumn(`${SECTION_4}\n${SECTION_4}`, report)).toThrow(
      'programme.md: expected one "## 4. Milestones" heading, found 2',
    );
    expect(() =>
      rewriteForecastColumn(SECTION_4.replace(/^Forecast column:.*$/m, "$&\n$&"), report),
    ).toThrow('programme.md §4: expected one "Forecast column:" line, found 2');
  });
});
