import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dateOfWorkingTime, workingDaysBetween } from "./calendar";
import { expand, type Graph, type Lane, type Queue, readGraph } from "./graph";
import {
  type Basis,
  compressChain,
  criticalChain,
  drawRun,
  type Forecast,
  forecast,
  lognormalFactor,
  mulberry32,
  type Pair,
  PRIOR,
  percentile,
  RUNS,
  SEED,
  simulate,
  type Timing,
  triangular,
  typicalPair,
} from "./schedule";

const START = "2026-10-12";
const FIXTURE = join(import.meta.dir, "fixtures/graph-2026-10-12.json");
const frozen = (): Graph => {
  const parsed: unknown = JSON.parse(readFileSync(FIXTURE, "utf8"));
  return readGraph(parsed);
};

type Spec = Record<string, { wave?: number; lane?: Lane; deps?: string[] }>;

/** A graph written by hand: sessions by id, the queues they sit in, one step of three with one on ops. */
function graphOf(
  spec: Spec,
  queues: Partial<Record<Queue, string[]>>,
  more: Partial<Graph> = {},
): Graph {
  return {
    sessions: Object.entries(spec).map(([id, one]) => {
      const [block = id, name = ""] = id.split("/");
      return { id, block, name, wave: one.wave ?? 1, lane: one.lane ?? "A", deps: one.deps ?? [] };
    }),
    queues: { ops: [], A: [], B: [], C: [], ...queues },
    steps: [{ cap: 3, ops: 1, until: [] }],
    pull: { sessions: [], after: [] },
    milestones: [],
    tickets: [],
    outside: [],
    ...more,
  };
}

const unit = (): Pair => ({ occupancy: 1, latency: 0 });
/** Samples that are all one pair: every draw is that pair, so a run has one outcome. */
const always = (pair: Pair, overhead = 1): Basis => ({
  kind: "measured",
  pairs: Array.from({ length: 6 }, () => pair),
  overhead,
});
const starts = (trace: Map<string, Timing>) =>
  Object.fromEntries([...trace].map(([id, timing]) => [id, timing.start]));
const scripted = (values: number[]) => {
  const left = [...values];
  return () => {
    const value = left.shift();
    if (value === undefined) throw new Error("the script ran out of numbers");
    return value;
  };
};

describe("the random draws", () => {
  test("the generator is seeded: the same seed gives the same numbers, all in [0, 1)", () => {
    const first = mulberry32(SEED);
    const second = mulberry32(SEED);
    const other = mulberry32(SEED + 1);
    const drawn = Array.from({ length: 1000 }, () => first());
    expect(Array.from({ length: 1000 }, () => second())).toEqual(drawn);
    expect(Array.from({ length: 1000 }, () => other())).not.toEqual(drawn);
    expect(drawn.every((value) => value >= 0 && value < 1)).toBe(true);
    expect(new Set(drawn).size).toBe(1000);
  });

  test("the prior is triangular(1.0, 1.4, 2.0) with a per-session CV of 0.5", () => {
    expect(PRIOR).toEqual({ low: 1.0, mode: 1.4, high: 2.0, cv: 0.5 });
    expect(triangular(0, 1.0, 1.4, 2.0)).toBe(1.0);
    expect(triangular(0.4, 1.0, 1.4, 2.0)).toBeCloseTo(1.4, 12);
    expect(triangular(1, 1.0, 1.4, 2.0)).toBe(2.0);
    // P(X ≤ 1.2) = (1.2 − 1)² / ((2 − 1)(1.4 − 1)) = 0.1; P(X ≤ 1.7) = 1 − (2 − 1.7)² / ((2 − 1)(2 − 1.4)) = 0.85.
    expect(triangular(0.1, 1.0, 1.4, 2.0)).toBeCloseTo(1.2, 12);
    expect(triangular(0.85, 1.0, 1.4, 2.0)).toBeCloseTo(1.7, 12);
    // Above the mode's 0.4: P(X ≤ x) = 0.5 where (2 − x)² = 0.5 × 0.6.
    expect(triangular(0.5, 1.0, 1.4, 2.0)).toBeCloseTo(2 - Math.sqrt(0.3), 12);
  });

  test("the lognormal factor has mean 1 and the coefficient of variation asked for", () => {
    expect(lognormalFactor(0, 0.5)).toBeCloseTo(1 / Math.sqrt(1.25), 12);
    const random = mulberry32(7);
    const draw = drawRun(
      { kind: "prior" },
      scripted([0, ...Array.from({ length: 400_000 }, random)]),
    );
    const factors = Array.from({ length: 200_000 }, () => draw().occupancy);
    const mean = factors.reduce((sum, value) => sum + value, 0) / factors.length;
    const variance = factors.reduce((sum, value) => sum + (value - mean) ** 2, 0) / factors.length;
    expect(mean).toBeCloseTo(1, 2);
    expect(Math.sqrt(variance) / mean).toBeCloseTo(0.5, 2);
  }, 60_000);

  test("the prior draws one throughput per run, and every session's time is its inverse times a factor", () => {
    // A second uniform of 0.25 makes the normal draw 0, so the factor is 1 / √1.25 for every session.
    const factor = 1 / Math.sqrt(1.25);
    const slowest = drawRun({ kind: "prior" }, scripted([0, 0.3, 0.25, 0.6, 0.25, 0.9, 0.25]));
    expect([slowest(), slowest(), slowest()]).toEqual([
      { occupancy: expect.closeTo(factor / 1.0, 12), latency: 0 },
      { occupancy: expect.closeTo(factor / 1.0, 12), latency: 0 },
      { occupancy: expect.closeTo(factor / 1.0, 12), latency: 0 },
    ]);
    const mode = drawRun({ kind: "prior" }, scripted([0.4, 0.3, 0.25, 0.6, 0.25]));
    expect(mode().occupancy).toBeCloseTo(factor / 1.4, 12);
    expect(mode().occupancy).toBeCloseTo(factor / 1.4, 12);
  });

  test("a measured run resamples the samples once, then every session draws from that set", () => {
    const a = { occupancy: 1, latency: 10 };
    const b = { occupancy: 2, latency: 20 };
    const c = { occupancy: 3, latency: 30 };
    // Three resampling draws pick a, a, b; c is not in this run's set whatever is drawn after.
    const draw = drawRun(
      { kind: "measured", pairs: [a, b, c], overhead: 1.5 },
      scripted([0.0, 0.3, 0.4, 0.99, 0.0, 0.5, 0.7]),
    );
    expect([draw(), draw(), draw(), draw()]).toEqual([
      { occupancy: 3, latency: 20 },
      { occupancy: 1.5, latency: 10 },
      { occupancy: 1.5, latency: 10 },
      { occupancy: 3, latency: 20 },
    ]);
    expect(() => drawRun({ kind: "measured", pairs: [], overhead: 1 }, () => 0.5)()).toThrow(
      "the measured basis holds no sample",
    );
  });

  test("the typical pair is 1 / 1.4 working days under the prior and the mean pair when measured", () => {
    expect(typicalPair({ kind: "prior" })).toEqual({ occupancy: 1 / 1.4, latency: 0 });
    expect(
      typicalPair({
        kind: "measured",
        pairs: [
          { occupancy: 1, latency: 0 },
          { occupancy: 3, latency: 1 },
        ],
        overhead: 1.5,
      }),
    ).toEqual({ occupancy: 3, latency: 0.5 });
    // The mean, not the middle value or the midrange: (1 + 1 + 4) / 3 and (0 + 0 + 3) / 3.
    expect(
      typicalPair({
        kind: "measured",
        pairs: [
          { occupancy: 1, latency: 0 },
          { occupancy: 1, latency: 0 },
          { occupancy: 4, latency: 3 },
        ],
        overhead: 1,
      }),
    ).toEqual({ occupancy: 2, latency: 1 });
  });

  test("a percentile is the nearest rank: the 1,700th of 2,000 values for P85", () => {
    const values = Array.from({ length: 2000 }, (_, index) => index + 1);
    expect(percentile(values, 50)).toBe(1000);
    expect(percentile(values, 85)).toBe(1700);
    expect(percentile([10, 20, 30], 50)).toBe(20);
    expect(percentile([10, 20, 30], 85)).toBe(30);
    expect(percentile([10], 50)).toBe(10);
    expect(() => percentile([], 50)).toThrow("a percentile needs at least one value");
  });
});

describe("one run", () => {
  test("a lane's queue of sessions that wait for nothing runs one at a time, in its order", () => {
    const graph = graphOf(
      { "B01/S1": {}, "B01/S2": {}, "B02/S1": {} },
      { A: ["B01/S1", "B01/S2", "B02/S1"] },
    );
    expect(Object.fromEntries(simulate(graph, new Set(), unit))).toEqual({
      "B01/S1": { start: 0, handoff: 1, merge: 1, queue: "A" },
      "B01/S2": { start: 1, handoff: 2, merge: 2, queue: "A" },
      "B02/S1": { start: 2, handoff: 3, merge: 3, queue: "A" },
    });
  });

  test("a queue takes the first session whose dependencies have merged, past one that still waits", () => {
    const graph = graphOf(
      {
        "B01/S1": { deps: ["B03"] },
        "B02/S1": {},
        "B03/S1": { lane: "B" },
        "B03/S2": { lane: "B" },
      },
      { A: ["B01/S1", "B02/S1"], B: ["B03/S1", "B03/S2"] },
    );
    expect(starts(simulate(graph, new Set(), unit))).toEqual({
      "B01/S1": 2,
      "B02/S1": 0,
      "B03/S1": 0,
      "B03/S2": 1,
    });
  });

  test("a session frees its slot at its hand-off and holds its dependants until its merge", () => {
    const graph = graphOf(
      { "B01/S1": {}, "B02/S1": {}, "B01/S2": { deps: ["B01/S1"] } },
      { A: ["B01/S1", "B01/S2", "B02/S1"] },
    );
    const trace = simulate(
      graph,
      new Set(),
      drawRun(always({ occupancy: 1, latency: 2 }), mulberry32(1)),
    );
    expect(Object.fromEntries(trace)).toEqual({
      "B01/S1": { start: 0, handoff: 1, merge: 3, queue: "A" },
      // The slot is free at the hand-off: the next session that waits for nothing starts then.
      "B02/S1": { start: 1, handoff: 2, merge: 4, queue: "A" },
      // The dependant waits for the merge, though the slot has been free since 2.
      "B01/S2": { start: 3, handoff: 4, merge: 6, queue: "A" },
    });
  });

  test("the overhead factor stretches the occupancy and not the latency", () => {
    const graph = graphOf(
      { "B01/S1": {}, "B01/S2": { deps: ["B01/S1"] } },
      { A: ["B01/S1", "B01/S2"] },
    );
    const draw = drawRun(always({ occupancy: 1, latency: 2 }, 1.5), mulberry32(1));
    expect(Object.fromEntries(simulate(graph, new Set(), draw))).toEqual({
      "B01/S1": { start: 0, handoff: 1.5, merge: 3.5, queue: "A" },
      "B01/S2": { start: 3.5, handoff: 5, merge: 7, queue: "A" },
    });
  });

  test("when the cap admits fewer than could start, the lower wave goes first, then ops, A, B, C", () => {
    const spec: Spec = {
      "B01/S1": { wave: 2, lane: "spine" },
      "B02/S1": { wave: 2, lane: "A" },
      "B03/S1": { wave: 1, lane: "B" },
      "B04/S1": { wave: 2, lane: "C" },
    };
    const queues = { ops: ["B01/S1"], A: ["B02/S1"], B: ["B03/S1"], C: ["B04/S1"] };
    const one = graphOf(spec, queues, { steps: [{ cap: 1, ops: 1, until: [] }] });
    expect(starts(simulate(one, new Set(), unit))).toEqual({
      "B03/S1": 0,
      "B01/S1": 1,
      "B02/S1": 2,
      "B04/S1": 3,
    });
    const two = graphOf(spec, queues, { steps: [{ cap: 2, ops: 1, until: [] }] });
    expect(starts(simulate(two, new Set(), unit))).toEqual({
      "B03/S1": 0,
      "B01/S1": 0,
      "B02/S1": 1,
      "B04/S1": 1,
    });
    // All four in one wave, one at a time: ops, then A, then B, then C — whatever order the graph lists them in.
    const level = graphOf(
      {
        "B04/S1": { lane: "C" },
        "B03/S1": { lane: "B" },
        "B02/S1": { lane: "A" },
        "B01/S1": { lane: "spine" },
      },
      queues,
      { steps: [{ cap: 1, ops: 1, until: [] }] },
    );
    expect(starts(simulate(level, new Set(), unit))).toEqual({
      "B01/S1": 0,
      "B02/S1": 1,
      "B03/S1": 2,
      "B04/S1": 3,
    });
  });

  test("a step lasts until every session of its block has merged, not until the first of them has", () => {
    const graph = graphOf(
      {
        "B01/S1": { lane: "spine" },
        "B01/S2": { lane: "spine", deps: ["B01/S1"] },
        "B02/S1": {},
      },
      { ops: ["B01/S1", "B01/S2"], A: ["B02/S1"] },
      {
        steps: [
          { cap: 1, ops: 1, until: ["B01"] },
          { cap: 3, ops: 1, until: [] },
        ],
      },
    );
    // Lane A's session is ready from 0 and waits for B01/S2's merge at 2.
    expect(starts(simulate(graph, new Set(), unit))).toEqual({
      "B01/S1": 0,
      "B01/S2": 1,
      "B02/S1": 2,
    });
  });

  test("a lane runs one session at a time in the step where ops runs two", () => {
    const graph = graphOf(
      {
        "B01/S1": { lane: "spine" },
        "B02/S1": { lane: "spine" },
        "B03/S1": { lane: "spine" },
        "B04/S1": {},
        "B05/S1": {},
      },
      { ops: ["B01/S1", "B02/S1", "B03/S1"], A: ["B04/S1", "B05/S1"] },
      { steps: [{ cap: 2, ops: 2, until: [] }] },
    );
    const trace = simulate(graph, new Set(["B01/S1", "B02/S1", "B03/S1"]), unit);
    // Two may run and ops has nothing left: lane A still takes its two sessions one after the other.
    expect(starts(trace)).toEqual({ "B04/S1": 0, "B05/S1": 1 });
    // With its sessions unmerged, ops does run two at once in that step.
    expect(starts(simulate(graph, new Set(["B04/S1", "B05/S1"]), unit))).toEqual({
      "B01/S1": 0,
      "B02/S1": 0,
      "B03/S1": 1,
    });
  });

  test("the steps: one at a time, then two with both on ops, then three with one on ops", () => {
    const graph = graphOf(
      {
        "B01/S1": { lane: "spine" },
        "B02/S1": { lane: "spine" },
        "B03/S1": { lane: "spine" },
        "B04/S1": { lane: "spine" },
        "B05/S1": { lane: "spine" },
        "B06/S1": { lane: "A" },
        "B07/S1": { lane: "B" },
      },
      { ops: ["B01/S1", "B02/S1", "B03/S1", "B04/S1", "B05/S1"], A: ["B06/S1"], B: ["B07/S1"] },
      {
        steps: [
          { cap: 1, ops: 1, until: ["B01"] },
          { cap: 2, ops: 2, until: ["B03/S1"] },
          { cap: 3, ops: 1, until: [] },
        ],
      },
    );
    expect(Object.fromEntries(simulate(graph, new Set(), unit))).toEqual({
      // Step 1: ops alone, though lanes A and B have a session ready.
      "B01/S1": { start: 0, handoff: 1, merge: 1, queue: "ops" },
      // Step 2: two at once, both on ops, the lanes still waiting for the cap.
      "B02/S1": { start: 1, handoff: 2, merge: 2, queue: "ops" },
      "B03/S1": { start: 1, handoff: 2, merge: 2, queue: "ops" },
      // Step 3: three at once, one of them on ops.
      "B04/S1": { start: 2, handoff: 3, merge: 3, queue: "ops" },
      "B06/S1": { start: 2, handoff: 3, merge: 3, queue: "A" },
      "B07/S1": { start: 2, handoff: 3, merge: 3, queue: "B" },
      "B05/S1": { start: 3, handoff: 4, merge: 4, queue: "ops" },
    });
  });

  test("a pull session runs on ops once its gate has merged, or on its own lane — whichever starts it first", () => {
    const spec: Spec = {
      "B01/S1": { lane: "spine" },
      "B02/S1": { lane: "A" },
      "B03/S1": { lane: "A" },
      "B03/S2": { lane: "A" },
    };
    const pulled = graphOf(
      spec,
      { ops: ["B01/S1", "B03/S1", "B03/S2"], A: ["B02/S1", "B03/S1", "B03/S2"] },
      { pull: { sessions: ["B03/S1", "B03/S2"], after: ["B01"] } },
    );
    const durations: Record<string, Pair> = {
      "B01/S1": { occupancy: 1, latency: 1 },
      "B02/S1": { occupancy: 2.5, latency: 0 },
    };
    const pairOf = (id: string) => durations[id] ?? unit();
    expect(Object.fromEntries(simulate(pulled, new Set(), pairOf))).toEqual({
      "B01/S1": { start: 0, handoff: 1, merge: 2, queue: "ops" },
      "B02/S1": { start: 0, handoff: 2.5, merge: 2.5, queue: "A" },
      // Ready from 0 and ops free from 1, it waits on ops for the gate's merge at 2.
      "B03/S1": { start: 2, handoff: 3, merge: 3, queue: "ops" },
      // Lane A is free at 2.5, before ops is: the lane runs its own session.
      "B03/S2": { start: 2.5, handoff: 3.5, merge: 3.5, queue: "A" },
    });
    // With lane A free, the lane runs it at once: the ops gate does not hold a lane's own session.
    const free = graphOf(
      { ...spec, "B02/S1": { lane: "B" } },
      { ops: ["B01/S1", "B03/S1", "B03/S2"], A: ["B03/S1", "B03/S2"], B: ["B02/S1"] },
      { pull: { sessions: ["B03/S1", "B03/S2"], after: ["B01"] } },
    );
    const trace = simulate(free, new Set(), pairOf);
    expect(trace.get("B03/S1")).toEqual({ start: 0, handoff: 1, merge: 1, queue: "A" });
    expect(trace.get("B03/S2")).toEqual({ start: 1, handoff: 2, merge: 2, queue: "A" });
  });

  test("a lane starts its W1 session once the W0 block that opens its queue has merged, while W0 sessions of other queues still run; ops still holds a pull session for its gate", () => {
    // W0: B03 on ops (the pull's gate), B05 opening lane A, B06 opening lane B. W1: B07/S1 on lane A
    // and B10/S1 on lane B, both also listed on ops as the pull.
    const graph = graphOf(
      {
        "B03/S1": { wave: 0, lane: "spine" },
        "B05/S1": { wave: 0, lane: "spine" },
        "B06/S1": { wave: 0, lane: "spine" },
        "B07/S1": { wave: 1, lane: "A", deps: ["B05"] },
        "B10/S1": { wave: 1, lane: "B" },
      },
      {
        ops: ["B03/S1", "B10/S1", "B07/S1"],
        A: ["B05/S1", "B07/S1"],
        B: ["B06/S1", "B10/S1"],
      },
      { pull: { sessions: ["B10/S1", "B07/S1"], after: ["B03"] } },
    );
    const durations: Record<string, Pair> = {
      "B03/S1": { occupancy: 1, latency: 1 },
      "B06/S1": { occupancy: 3, latency: 0 },
    };
    const trace = simulate(graph, new Set(), (id) => durations[id] ?? unit());
    expect(Object.fromEntries(trace)).toEqual({
      "B03/S1": { start: 0, handoff: 1, merge: 2, queue: "ops" },
      "B05/S1": { start: 0, handoff: 1, merge: 1, queue: "A" },
      "B06/S1": { start: 0, handoff: 3, merge: 3, queue: "B" },
      // B05 has merged at 1 and lane A goes on to W1 then, on its own slot: B06/S1 runs on lane B
      // until 3 and B03/S1, handed off on ops, has not merged.
      "B07/S1": { start: 1, handoff: 2, merge: 2, queue: "A" },
      // Ready from 0, with ops free from 1 and its own lane taken until 3: ops starts it at 2, when
      // the gate merges.
      "B10/S1": { start: 2, handoff: 3, merge: 3, queue: "ops" },
    });
  });

  test("sessions that have merged are finished before the start", () => {
    const graph = graphOf(
      { "B01/S1": {}, "B01/S2": { deps: ["B01/S1"] }, "B02/S1": { deps: ["B01"] } },
      { A: ["B01/S1", "B01/S2", "B02/S1"] },
    );
    expect(starts(simulate(graph, new Set(["B01/S1"]), unit))).toEqual({
      "B01/S2": 0,
      "B02/S1": 1,
    });
    expect(simulate(graph, new Set(["B01/S1", "B01/S2", "B02/S1"]), unit).size).toBe(0);
  });

  test("a session merged before the start has merged for a concurrency step and for the pull's gate", () => {
    const graph = graphOf(
      {
        "B01/S1": { lane: "spine" },
        "B02/S1": {},
        "B04/S1": { lane: "B" },
        "B03/S1": { lane: "B" },
      },
      { ops: ["B01/S1", "B03/S1"], A: ["B02/S1"], B: ["B04/S1", "B03/S1"] },
      {
        steps: [
          { cap: 1, ops: 1, until: ["B01"] },
          { cap: 3, ops: 1, until: [] },
        ],
        pull: { sessions: ["B03/S1"], after: ["B01"] },
      },
    );
    // B01/S1 has merged: the run opens in the second step and ops pulls at once, so three start at 0.
    expect(Object.fromEntries(simulate(graph, new Set(["B01/S1"]), unit))).toEqual({
      "B02/S1": { start: 0, handoff: 1, merge: 1, queue: "A" },
      "B04/S1": { start: 0, handoff: 1, merge: 1, queue: "B" },
      "B03/S1": { start: 0, handoff: 1, merge: 1, queue: "ops" },
    });
    // Unmerged, it runs alone first, and the others wait for its merge at 1.
    expect(starts(simulate(graph, new Set(), unit))).toEqual({
      "B01/S1": 0,
      "B02/S1": 1,
      "B04/S1": 1,
      "B03/S1": 1,
    });
  });

  test("a session that takes no time lets the next one start at the same instant", () => {
    const graph = graphOf(
      { "B01/S1": {}, "B01/S2": { deps: ["B01/S1"] }, "B02/S1": { deps: ["B01"] } },
      { A: ["B01/S1", "B01/S2", "B02/S1"] },
    );
    const trace = simulate(graph, new Set(), (id) =>
      id === "B02/S1" ? unit() : { occupancy: 0, latency: 0 },
    );
    expect(starts(trace)).toEqual({ "B01/S1": 0, "B01/S2": 0, "B02/S1": 0 });
    expect(trace.get("B02/S1")?.merge).toBe(1);
  });

  test("a session that takes no time has merged before any other queue picks at that instant", () => {
    const graph = graphOf(
      { "B01/S1": { lane: "spine" }, "B02/S1": { deps: ["B01/S1"] }, "B03/S1": {} },
      { ops: ["B01/S1"], A: ["B02/S1", "B03/S1"] },
    );
    const trace = simulate(graph, new Set(), (id) =>
      id === "B01/S1" ? { occupancy: 0, latency: 0 } : unit(),
    );
    // B01/S1 has merged at 0, so lane A's first session is ready and goes before its second.
    expect(starts(trace)).toEqual({ "B01/S1": 0, "B02/S1": 0, "B03/S1": 1 });
    // With a latency it has not merged at 0, and lane A takes the session that waits for nothing.
    const held = simulate(graph, new Set(), (id) =>
      id === "B01/S1" ? { occupancy: 0, latency: 0.5 } : unit(),
    );
    expect(starts(held)).toEqual({ "B01/S1": 0, "B03/S1": 0, "B02/S1": 1 });
  });

  test("a deadlock is an error naming each stuck session and what it waits for", () => {
    const graph = graphOf(
      {
        "B01/S1": {},
        "B01/S2": { deps: ["B01/S1", "B02"] },
        "B02/S1": { lane: "B", deps: ["B01/S2"] },
        "B02/S2": { lane: "B", deps: ["B02/S1"] },
      },
      { A: ["B01/S1", "B01/S2"], B: ["B02/S1", "B02/S2"] },
    );
    expect(() => simulate(graph, new Set(), unit)).toThrow(
      "deadlock: no session is running and none can start — B01/S2 waits for B02; B02/S1 waits for B01/S2; B02/S2 waits for B02/S1",
    );
    expect(() => forecast(graph, new Set(), { kind: "prior" }, START)).toThrow(
      "B01/S2 waits for B02",
    );
  });

  test("a pull session that only ops holds, behind a gate that waits for it, is named with its gate", () => {
    const graph = graphOf(
      { "B01/S1": { lane: "spine", deps: ["B02/S1"] }, "B02/S1": {} },
      { ops: ["B01/S1", "B02/S1"] },
      { pull: { sessions: ["B02/S1"], after: ["B01"] } },
    );
    expect(() => simulate(graph, new Set(), unit)).toThrow(
      "deadlock: no session is running and none can start — B01/S1 waits for B02/S1; B02/S1 waits for B01/S1",
    );
  });

  test("a graph the run cannot use is refused by name", () => {
    const graph = graphOf(
      { "B01/S1": {}, "B02/S1": { deps: ["B01"] } },
      { A: ["B01/S1", "B02/S1"] },
    );
    expect(() =>
      simulate({ ...graph, queues: { ...graph.queues, A: ["B01/S1"] } }, new Set(), unit),
    ).toThrow("B02/S1 is in no queue");
    expect(() => simulate(graph, new Set(["B09/S1"]), unit)).toThrow(
      "the merged sessions: B09/S1 is not a session of the graph",
    );
    expect(() =>
      simulate(graphOf({ "B02/S1": { deps: ["B01"] } }, { A: ["B02/S1"] }), new Set(), unit),
    ).toThrow("B02/S1 waits for: B01 is not a block of the graph");
    expect(() =>
      simulate(graphOf({ "B02/S1": { deps: ["B01/S1"] } }, { A: ["B02/S1"] }), new Set(), unit),
    ).toThrow("B02/S1 waits for: B01/S1 is not a session of the graph");
    expect(() =>
      simulate(
        { ...graph, sessions: [...graph.sessions, ...graph.sessions.slice(0, 1)] },
        new Set(),
        unit,
      ),
    ).toThrow("B01/S1 is in the graph twice");
    expect(() =>
      simulate({ ...graph, queues: { ...graph.queues, B: ["B03/S1"] } }, new Set(), unit),
    ).toThrow("queue B: B03/S1 is not a session of the graph");
    expect(() =>
      forecast(
        { ...graph, milestones: [{ id: "M0", commitment: START, members: ["B07"] }] },
        new Set(),
        { kind: "prior" },
        START,
      ),
    ).toThrow("M0: B07 is not a block of the graph");
    expect(() => simulate({ ...graph, steps: [] }, new Set(), unit)).toThrow(
      "the graph's last concurrency step must wait for nothing",
    );
    expect(() =>
      simulate({ ...graph, steps: [{ cap: 1, ops: 1, until: ["B01"] }] }, new Set(), unit),
    ).toThrow("the graph's last concurrency step must wait for nothing");
    expect(() =>
      simulate({ ...graph, steps: [{ cap: 0, ops: 1, until: [] }] }, new Set(), unit),
    ).toThrow("a concurrency step needs a cap and an ops allowance of at least 1 (cap 0, ops 1)");
    expect(() =>
      simulate({ ...graph, steps: [{ cap: 3, ops: 0, until: [] }] }, new Set(), unit),
    ).toThrow("a concurrency step needs a cap and an ops allowance of at least 1 (cap 3, ops 0)");
    expect(() => simulate(graph, new Set(), () => ({ occupancy: Number.NaN, latency: 0 }))).toThrow(
      "B01/S1: occupancy NaN and latency 0 are not both times",
    );
  });
});

describe("need-by dates and the critical chain", () => {
  // Lane A runs B01/S1 then B01/S2; lane B runs B02 once B01/S1 has merged; lane C runs B03 once all
  // of B02 has. One working day each: B01/S1 0–1, B01/S2 1–2, B02/S1 1–2, B02/S2 2–3, B03/S1 3–4.
  const graph = graphOf(
    {
      "B01/S1": {},
      "B01/S2": { deps: ["B01/S1"] },
      "B02/S1": { lane: "B", deps: ["B01/S1"] },
      "B02/S2": { lane: "B", deps: ["B02/S1"] },
      "B03/S1": { lane: "C", deps: ["B02"] },
    },
    { A: ["B01/S1", "B01/S2"], B: ["B02/S1", "B02/S2"], C: ["B03/S1"] },
    {
      milestones: [
        { id: "M0", commitment: "2026-10-13", members: ["B01"] },
        { id: "M1", commitment: "2026-10-16", members: ["B01", "B02", "B03"] },
      ],
      tickets: [
        { code: "T1", gates: ["B02"] },
        { code: "T2", gates: ["B03/S1"] },
        { code: "T3", gates: ["B01/S2", "B02/S2"] },
        { code: "T4", gates: ["B01/S1"] },
        { code: "T5", gates: [] },
        { code: "T6", gates: ["B03/S1", "B02/S2", "B02/S1"] },
      ],
    },
  );
  const day = always({ occupancy: 1, latency: 0 });

  test("a milestone's P50 and P85 are the day its last session merges", () => {
    const result = forecast(graph, new Set(), day, START, { runs: 20 });
    expect(result.milestones).toEqual([
      // Finished at 2 working days: Tuesday 13 October.
      {
        id: "M0",
        commitment: "2026-10-13",
        reached: false,
        p50: "2026-10-13",
        p85: "2026-10-13",
        chain: "B01",
      },
      // Finished at 4: Thursday 15 October.
      {
        id: "M1",
        commitment: "2026-10-16",
        reached: false,
        p50: "2026-10-15",
        p85: "2026-10-15",
        chain: "B01/S1 → B02 → B03",
      },
    ]);
  });

  test("a ticket's need-by is the day the first session it gates would start", () => {
    expect(forecast(graph, new Set(), day, START, { runs: 20 }).needBy).toEqual([
      // B02/S1 starts at 1, the end of Monday 12 October.
      { ticket: "T1", date: "2026-10-12", session: "B02/S1" },
      // B03/S1 starts at 3: Wednesday 14 October.
      { ticket: "T2", date: "2026-10-14", session: "B03/S1" },
      // B01/S2 starts at 1 and B02/S2 at 2.
      { ticket: "T3", date: "2026-10-12", session: "B01/S2" },
      { ticket: "T4", date: "2026-10-12", session: "B01/S1" },
      { ticket: "T5", date: null, session: null },
      // Listed last of the three it gates, B02/S1 is the one that starts first, at 1.
      { ticket: "T6", date: "2026-10-12", session: "B02/S1" },
    ]);
  });

  test("P50 and P85 are ranks 50 and 85 of the runs: a milestone's finish, a ticket's first start", () => {
    const chain = graphOf(
      { "B01/S1": {}, "B02/S1": { deps: ["B01"] } },
      { A: ["B01/S1", "B02/S1"] },
      {
        milestones: [{ id: "M0", commitment: START, members: ["B01", "B02"] }],
        tickets: [{ code: "T1", gates: ["B02"] }],
      },
    );
    const basis: Basis = {
      kind: "measured",
      pairs: [1, 2, 3, 5, 8, 13].map((occupancy) => ({ occupancy, latency: 0 })),
      overhead: 1,
    };
    const runs = 40;
    // The same draws, replayed: a run resamples, then B01/S1 and B02/S1 take one pair each.
    const random = mulberry32(SEED);
    const firstStarts: number[] = [];
    const finishes: number[] = [];
    for (let index = 0; index < runs; index += 1) {
      const draw = drawRun(basis, random);
      const first = draw().occupancy;
      firstStarts.push(first);
      finishes.push(first + draw().occupancy);
    }
    /** The day of the value at rank ⌈percent × 40 / 100⌉, counted by hand: 20 for P50, 34 for P85. */
    const day = (values: number[], rank: number) =>
      dateOfWorkingTime(START, [...values].sort((a, b) => a - b)[rank - 1] ?? Number.NaN);
    const result = forecast(chain, new Set(), basis, START, { runs });
    expect(result.milestones[0]).toMatchObject({ p50: day(finishes, 20), p85: day(finishes, 34) });
    expect(result.needBy).toEqual([
      { ticket: "T1", date: day(firstStarts, 20), session: "B02/S1" },
    ]);
    // The ranks below and the mean fall on other days, so none of those can stand in.
    const mean = firstStarts.reduce((sum, value) => sum + value, 0) / runs;
    const others = [
      day(finishes, 34),
      day(finishes, 16),
      day(finishes, 24),
      day(firstStarts, 34),
      day(firstStarts, 6),
      dateOfWorkingTime(START, mean),
    ];
    expect(others).not.toContain(day(finishes, 20));
    expect(others.slice(3)).not.toContain(day(firstStarts, 20));
    expect(day(finishes, 34)).not.toBe(day(finishes, 32));
  });

  test("merged sessions leave a milestone reached and a ticket with nothing left to gate", () => {
    const result = forecast(graph, new Set(["B01/S1", "B01/S2"]), day, START, { runs: 20 });
    expect(result.milestones[0]).toEqual({
      id: "M0",
      commitment: "2026-10-13",
      reached: true,
      p50: null,
      p85: null,
      chain: null,
    });
    expect(criticalChain(graph, new Set(["B01/S1", "B01/S2"]), day, "M0")).toEqual([]);
    // B02 starts at 0 now: B02/S1 0–1, B02/S2 1–2, B03/S1 2–3.
    expect(result.milestones[1]).toMatchObject({
      p50: "2026-10-14",
      p85: "2026-10-14",
      chain: "B02 → B03",
    });
    expect(result.needBy.slice(2, 4)).toEqual([
      { ticket: "T3", date: "2026-10-12", session: "B02/S2" },
      { ticket: "T4", date: null, session: null },
    ]);
  });

  test("with latency the chain follows the merge that released each start", () => {
    // Occupancy 1, latency 1: B01/S1 0–1 merged 2; B02/S1 2–3 merged 4; B02/S2 4–5 merged 6; B03/S1 6–7 merged 8.
    const result = forecast(graph, new Set(), always({ occupancy: 1, latency: 1 }), START, {
      runs: 5,
    });
    expect(result.milestones[1]).toMatchObject({ p50: "2026-10-21", chain: "B01/S1 → B02 → B03" });
    expect(criticalChain(graph, new Set(), always({ occupancy: 1, latency: 1 }), "M1")).toEqual([
      "B01/S1",
      "B02/S1",
      "B02/S2",
      "B03/S1",
    ]);
    expect(() => criticalChain(graph, new Set(), day, "M9")).toThrow(
      "M9 is not a milestone of the graph",
    );
  });

  test("a start fixed by the slot's previous session, or by the cap, puts that session on the chain", () => {
    // B03/S1 on lane B hands off at 1 too, and the graph lists it first: it is not what lane A waited for.
    const lane = graphOf(
      { "B03/S1": { lane: "B" }, "B01/S1": {}, "B02/S1": {} },
      { A: ["B01/S1", "B02/S1"], B: ["B03/S1"] },
      { milestones: [{ id: "M0", commitment: START, members: ["B02"] }] },
    );
    expect(criticalChain(lane, new Set(), day, "M0")).toEqual(["B01/S1", "B02/S1"]);
    const capped = graphOf(
      { "B01/S1": { lane: "spine" }, "B02/S1": {} },
      { ops: ["B01/S1"], A: ["B02/S1"] },
      {
        steps: [{ cap: 1, ops: 1, until: [] }],
        milestones: [{ id: "M0", commitment: START, members: ["B02"] }],
      },
    );
    expect(criticalChain(capped, new Set(), day, "M0")).toEqual(["B01/S1", "B02/S1"]);
    const stepped = graphOf(
      { "B01/S1": { lane: "spine" }, "B02/S1": {}, "B03/S1": { lane: "B" } },
      { ops: ["B01/S1"], A: ["B02/S1"], B: ["B03/S1"] },
      {
        steps: [
          { cap: 1, ops: 1, until: ["B01"] },
          { cap: 3, ops: 1, until: [] },
        ],
        milestones: [{ id: "M0", commitment: START, members: ["B03"] }],
      },
    );
    // Occupancy 1, latency 0.5: B01/S1 frees the cap at 1 for B02/S1; B03/S1 waits for the next
    // step, which B01/S1's merge opens at 1.5 while B02/S1 is still running.
    const late = always({ occupancy: 1, latency: 0.5 });
    expect(starts(simulate(stepped, new Set(), drawRun(late, mulberry32(1))))).toEqual({
      "B01/S1": 0,
      "B02/S1": 1,
      "B03/S1": 1.5,
    });
    expect(criticalChain(stepped, new Set(), late, "M0")).toEqual(["B01/S1", "B03/S1"]);
    // Under the cap of one, B02/S1 starts at B01/S1's hand-off at 1, before its merge at 1.5.
    const run = simulate(capped, new Set(), drawRun(late, mulberry32(1)));
    expect(run.get("B01/S1")).toEqual({ start: 0, handoff: 1, merge: 1.5, queue: "ops" });
    expect(run.get("B02/S1")?.start).toBe(1);
    expect(criticalChain(capped, new Set(), late, "M0")).toEqual(["B01/S1", "B02/S1"]);
  });

  test("the chain is read from the run where every session takes the typical pair, not from a drawn run", () => {
    // X then W on lane A; Z on lane C waits for X's merge. Mean pair: occupancy 1.75, latency 0.25,
    // so X 0–1.75 merged 2, W 1.75–3.5 merged 3.75, Z 2–3.75 merged 4: Z is last, after X's merge.
    const graph = graphOf(
      { "B01/S1": {}, "B02/S1": { lane: "C", deps: ["B01/S1"] }, "B03/S1": {} },
      { A: ["B01/S1", "B03/S1"], C: ["B02/S1"] },
      { milestones: [{ id: "M0", commitment: START, members: ["B02", "B03"] }] },
    );
    const spread: Basis = {
      kind: "measured",
      pairs: [
        { occupancy: 3, latency: 0 },
        { occupancy: 0.5, latency: 0.5 },
      ],
      overhead: 1,
    };
    expect(typicalPair(spread)).toEqual({ occupancy: 1.75, latency: 0.25 });
    expect(criticalChain(graph, new Set(), spread, "M0")).toEqual(["B01/S1", "B02/S1"]);
    /** The last of `runs` drawn runs, replayed: each session takes one pair, in the graph's order. */
    const lastDrawn = (runs: number) => {
      const random = mulberry32(SEED);
      let pairs = new Map<string, Pair>();
      for (let index = 0; index < runs; index += 1) {
        const draw = drawRun(spread, random);
        pairs = new Map(graph.sessions.map((session) => [session.id, draw()]));
      }
      return simulate(graph, new Set(), (id) => pairs.get(id) ?? unit());
    };
    // A number of runs whose last drawn run ends with W, not with Z.
    const runs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].find((count) => {
      const trace = lastDrawn(count);
      return (trace.get("B03/S1")?.merge ?? 0) > (trace.get("B02/S1")?.merge ?? 0);
    });
    expect(runs).toBeDefined();
    expect(forecast(graph, new Set(), spread, START, { runs }).milestones[0]?.chain).toBe(
      "B01 → B02",
    );
    // A pair of occupancy 1 and no latency would end W and Z together, and the walk would start from W.
    expect(criticalChain(graph, new Set(), day, "M0")).toEqual(["B01/S1", "B03/S1"]);
  });

  test("when two dependencies merge at the instant a session starts, the one of its own block is followed", () => {
    const graph = graphOf(
      {
        "B02/S1": { lane: "B" },
        "B01/S1": {},
        "B01/S2": { deps: ["B02/S1", "B01/S1"] },
      },
      { A: ["B01/S1", "B01/S2"], B: ["B02/S1"] },
      { milestones: [{ id: "M0", commitment: START, members: ["B01"] }] },
    );
    expect(criticalChain(graph, new Set(), day, "M0")).toEqual(["B01/S1", "B01/S2"]);
  });

  test("a chain is printed by block: a whole block by its id, a run of sessions as a range", () => {
    const blocks = graphOf(
      {
        "B04/S1": {},
        "B04/S2": {},
        "B04/S2b": {},
        "B04/S5": {},
        "B04/S3": {},
        "B05/S1": {},
        "B05/S2": {},
        "B07/S1": {},
      },
      {},
    );
    expect(
      compressChain(blocks, [
        "B04/S1",
        "B04/S2",
        "B04/S2b",
        "B04/S5",
        "B05/S1",
        "B05/S2",
        "B07/S1",
      ]),
    ).toBe("B04/S1–S5 → B05 → B07");
    expect(compressChain(blocks, ["B04/S1", "B04/S2", "B04/S5", "B04/S3", "B05/S2"])).toBe(
      "B04/S1–S2, S5–S3 → B05/S2",
    );
    expect(compressChain(blocks, ["B05/S1", "B04/S5", "B05/S2"])).toBe("B05/S1 → B04/S5 → B05/S2");
    expect(compressChain(blocks, [])).toBe("");
  });
});

describe("the forecast", () => {
  test("the runs constant is 2,000 and the seed is fixed", () => {
    expect(RUNS).toBe(2000);
    expect(SEED).toBe(20261008);
  });

  test("the same seed gives the same forecast, and another seed another", () => {
    const graph = frozen();
    const first = forecast(graph, new Set(), { kind: "prior" }, START);
    expect(forecast(graph, new Set(), { kind: "prior" }, START)).toEqual(first);
    expect(forecast(graph, new Set(), { kind: "prior" }, START, { seed: SEED })).toEqual(first);
    expect(forecast(graph, new Set(), { kind: "prior" }, START, { seed: 1 })).not.toEqual(first);
  }, 60_000);

  test("a number of runs that is not a positive whole number is refused", () => {
    expect(() => forecast(frozen(), new Set(), { kind: "prior" }, START, { runs: 0 })).toThrow(
      "0 is not a number of runs",
    );
  });

  // Source: programme.md §4, Forecast column as of 2026-10-08 (the plan's seeded P50 · P85).
  const SEEDED: Record<string, string> = {
    M0: "2026-11-02",
    M1: "2026-11-25",
    M2: "2026-12-16",
    M3: "2026-12-31",
    M4: "2027-01-22",
    M5: "2027-02-10",
    M6: "2027-03-05",
  };
  const SEEDED_P50: Record<string, string> = {
    M0: "2026-10-28",
    M1: "2026-11-18",
    M2: "2026-12-07",
    M3: "2026-12-16",
    M4: "2027-01-07",
    M5: "2027-01-22",
    M6: "2027-02-11",
  };

  test("the seeded dates are the Forecast column of the frozen copy of §4, as of 2026-10-08", () => {
    const section = readFileSync(join(import.meta.dir, "fixtures/programme-section-4.md"), "utf8");
    expect(section).toContain("\nForecast column: as of 2026-10-08, prior, pre-fold");
    for (const id of Object.keys(SEEDED)) {
      const row = section.split("\n").find((line) => line.startsWith(`| **${id} — `));
      expect([id, row?.split(" | ")[3]?.slice(0, 23)]).toEqual([
        id,
        `${SEEDED_P50[id]} · ${SEEDED[id]}`,
      ]);
    }
    expect(Object.keys(SEEDED_P50)).toEqual(Object.keys(SEEDED));
  });

  const prior = forecast(frozen(), new Set(), { kind: "prior" }, START);
  const distancesOf = (result: Forecast, seeded: Record<string, string>, of: "p50" | "p85") =>
    Object.fromEntries(
      result.milestones.map((one) => [
        one.id,
        workingDaysBetween(seeded[one.id] ?? "", one[of] ?? ""),
      ]),
    );
  const distances = (seeded: Record<string, string>, of: "p50" | "p85") =>
    distancesOf(prior, seeded, of);

  test("from the frozen graph with nothing merged, the prior's P85s are within 2 working days of the plan's seeded forecasts for M0, M1, M2, M3 and M6", () => {
    const measured = distances(SEEDED, "p85");
    for (const id of ["M0", "M1", "M2", "M3", "M6"]) {
      expect([id, Math.abs(measured[id] ?? Number.NaN) <= 2]).toEqual([id, true]);
    }
  });

  test("M4 and M5 land 3 working days after their seeded P85s, outside that tolerance", () => {
    expect(distances(SEEDED, "p85")).toEqual({ M0: 0, M1: 0, M2: 1, M3: 0, M4: 3, M5: 3, M6: 2 });
  });

  test("with B24's sessions not waiting for B22/S9 and nothing else changed, every milestone's P85 is within 2 working days of the plan's seeded forecast", () => {
    // Source: programme.md §5 (B24's row names `B22` whole; B22's row moves S9 to W4) and
    // blocks/B22.md, Sessions ("the M4 path is S1–S8 and S10–S12").
    const graph = frozen();
    const wave = (id: string) => graph.sessions.find((one) => one.id === id)?.wave;
    const b24 = graph.sessions.filter((one) => one.block === "B24");
    expect(b24.map((one) => [one.wave, one.deps.includes("B22")])).toEqual(
      Array.from({ length: 10 }, () => [3, true]),
    );
    expect(wave("B22/S9")).toBe(4);
    const path = expand("B22", graph.sessions).filter((id) => id !== "B22/S9");
    expect(path).toHaveLength(11);
    const variant: Graph = {
      ...graph,
      sessions: graph.sessions.map((one) =>
        one.block === "B24"
          ? { ...one, deps: one.deps.flatMap((dep) => (dep === "B22" ? path : [dep])) }
          : one,
      ),
    };
    const result = forecast(variant, new Set(), { kind: "prior" }, START);
    const p85 = distancesOf(result, SEEDED, "p85");
    for (const id of Object.keys(SEEDED)) {
      expect([id, Math.abs(p85[id] ?? Number.NaN) <= 2]).toEqual([id, true]);
    }
    expect(p85).toEqual({ M0: 0, M1: 0, M2: 1, M3: 0, M4: 2, M5: 2, M6: 1 });
    expect(distancesOf(result, SEEDED_P50, "p50")).toEqual({
      M0: 0,
      M1: 0,
      M2: 1,
      M3: 1,
      M4: 2,
      M5: 2,
      M6: 2,
    });
  }, 60_000);

  test("the prior's P50s land 0 to 3 working days after the seeded ones", () => {
    expect(prior.milestones.map((one) => [one.id, one.p50])).toEqual([
      ["M0", "2026-10-28"],
      ["M1", "2026-11-18"],
      ["M2", "2026-12-08"],
      ["M3", "2026-12-17"],
      ["M4", "2027-01-12"],
      ["M5", "2027-01-26"],
      ["M6", "2027-02-15"],
    ]);
    expect(distances(SEEDED_P50, "p50")).toEqual({
      M0: 0,
      M1: 0,
      M2: 1,
      M3: 1,
      M4: 3,
      M5: 2,
      M6: 2,
    });
  });

  test("the prior's need-by dates for tickets of the frozen graph, with the session each names", () => {
    const of = (code: string) => {
      const found = prior.needBy.find((one) => one.ticket === code);
      return [found?.date, found?.session];
    };
    expect([of("T5"), of("P7"), of("P1"), of("R18")]).toEqual([
      ["2026-10-16", "B04/S1"],
      ["2026-10-23", "B07/S1"],
      ["2026-11-25", "B15/S1"],
      ["2027-01-08", "B27/S7"],
    ]);
    // B32 runs S1b first, so that is the session T11 and R17 are needed before.
    expect(of("T11")).toEqual(["2027-01-22", "B32/S1b"]);
    expect(of("R17")).toEqual(["2027-01-22", "B32/S1b"]);
  });

  test("each milestone's chain is the one read from the typical-pair run of the frozen graph", () => {
    expect(prior.milestones[0]?.chain).toBe("B01 → B02 → B04/S1–S5 → B06");
    for (const one of prior.milestones) {
      const chain = criticalChain(frozen(), new Set(), { kind: "prior" }, one.id);
      expect([one.id, one.chain]).toEqual([one.id, compressChain(frozen(), chain)]);
    }
  });

  test("without a number of runs the forecast makes 2,000", () => {
    const graph = frozen();
    expect(forecast(graph, new Set(), { kind: "prior" }, START, { runs: RUNS })).toEqual(prior);
    expect(forecast(graph, new Set(), { kind: "prior" }, START, { runs: 200 })).not.toEqual(prior);
  }, 60_000);

  test("a forecast that runs past the calendar's end names the milestone and the percentile", () => {
    const graph = graphOf(
      { "B01/S1": {} },
      { A: ["B01/S1"] },
      { milestones: [{ id: "M0", commitment: START, members: ["B01"] }] },
    );
    // 320 working days from 12 October 2026 is past 31 December 2027, where the calendar ends.
    expect(() =>
      forecast(graph, new Set(), always({ occupancy: 320, latency: 0 }), START, { runs: 3 }),
    ).toThrow(
      "M0 P50, 320.0 working days from 2026-10-12: 2028-01-01 is outside the working calendar (2026-01-01 to 2027-12-31)",
    );
  });
});

describe("the scheduler on the frozen graph", () => {
  const graph = frozen();
  const ids = (reference: string) => expand(reference, graph.sessions);
  const noisy: Basis = {
    kind: "measured",
    pairs: [
      { occupancy: 0.02, latency: 0.9 },
      { occupancy: 0.4, latency: 0 },
      { occupancy: 0, latency: 0 },
      { occupancy: 1.3, latency: 0.25 },
      { occupancy: 0.1, latency: 2 },
      { occupancy: 0.7, latency: 0.5 },
    ],
    overhead: 1.2,
  };

  /** What one run broke of the rules checked below, as sentences. */
  function broken(trace: Map<string, Timing>): string[] {
    const out: string[] = [];
    const timing = (id: string): Timing => {
      const found = trace.get(id);
      if (found === undefined) throw new Error(`${id} did not run`);
      return found;
    };
    const stepAt = (time: number) =>
      graph.steps.find((step) => step.until.flatMap(ids).some((id) => timing(id).merge > time)) ??
      graph.steps.at(-1);
    const gate = graph.pull.after.flatMap(ids);
    for (const session of graph.sessions) {
      const own = timing(session.id);
      if (!(Number.isFinite(own.merge) && own.start <= own.handoff && own.handoff <= own.merge)) {
        out.push(`${session.id} does not finish`);
      }
      for (const dep of session.deps.flatMap(ids)) {
        if (own.start < timing(dep).merge) out.push(`${session.id} starts before ${dep} merges`);
      }
      if (!graph.queues[own.queue].includes(session.id)) {
        out.push(`${session.id} runs on ${own.queue}, which does not list it`);
      }
      if (own.queue === "ops" && graph.pull.sessions.includes(session.id)) {
        for (const id of gate) {
          if (own.start < timing(id).merge) out.push(`${session.id} is pulled before ${id} merges`);
        }
      }
      // Every session that holds its slot at the instant this one starts.
      const step = stepAt(own.start);
      const busy = graph.sessions.filter((other) => {
        const one = timing(other.id);
        return one.start <= own.start && own.start < one.handoff;
      });
      const on = (queue: Queue) => busy.filter((other) => timing(other.id).queue === queue).length;
      if (step === undefined || busy.length > step.cap) {
        out.push(`${busy.length} sessions run at ${own.start}, over the cap`);
      }
      if (step !== undefined && on("ops") > step.ops) {
        out.push(`${on("ops")} sessions run on ops at ${own.start}, over ${step.ops}`);
      }
      for (const lane of ["A", "B", "C"] as const) {
        if (on(lane) > 1) out.push(`${on(lane)} sessions run on lane ${lane} at ${own.start}`);
      }
    }
    return out;
  }

  test("B25/S7, in W3, waits for B25/S2 and not for S3–S6, which run in W4; B22/S10 waits for B22/S8", () => {
    const one = (id: string) => graph.sessions.find((session) => session.id === id);
    const waves = (names: string[]) => names.map((id) => one(id)?.wave);
    expect(waves(["B25/S2", "B25/S3", "B25/S4", "B25/S5", "B25/S6", "B25/S7"])).toEqual([
      3, 4, 4, 4, 4, 3,
    ]);
    expect(one("B25/S7")?.deps.filter((dep) => dep.startsWith("B25/"))).toEqual(["B25/S2"]);
    expect(waves(["B22/S8", "B22/S9", "B22/S10"])).toEqual([3, 4, 3]);
    expect(one("B22/S10")?.deps.filter((dep) => dep.startsWith("B22/"))).toEqual(["B22/S8"]);
  });

  test("the steps on ops are one, two, then one", () => {
    expect(graph.steps.map((step) => [step.cap, step.ops])).toEqual([
      [1, 1],
      [2, 2],
      [3, 1],
    ]);
  });

  test.each([
    ["the prior", { kind: "prior" } as const],
    ["measured samples with latency and a zero occupancy", noisy],
  ])(
    "50 runs under %s break none of the rules `broken` checks and finish every session",
    (_label, basis) => {
      const random = mulberry32(SEED);
      let pulledOnOps = 0;
      for (let index = 0; index < 50; index += 1) {
        const trace = simulate(graph, new Set(), drawRun(basis, random));
        expect(trace.size).toBe(graph.sessions.length);
        expect(broken(trace)).toEqual([]);
        pulledOnOps += graph.pull.sessions.filter((id) => trace.get(id)?.queue === "ops").length;
      }
      expect(pulledOnOps).toBeGreaterThan(0);
    },
    60_000,
  );

  test("the check itself reds on a run that breaks a rule", () => {
    const trace = simulate(graph, new Set(), unit);
    const early = new Map(trace);
    early.set("B02/S1", { start: 0, handoff: 1, merge: 1, queue: "ops" });
    expect(broken(early)).toContain("B02/S1 starts before B01/S1 merges");
    expect(broken(early)).toContain("2 sessions run at 0, over the cap");
    const doubled = new Map(trace);
    const seventh = trace.get("B05/S2");
    if (seventh === undefined) throw new Error("B05/S2 did not run");
    doubled.set("B07/S4", { ...seventh, queue: "A" });
    expect(broken(doubled).some((line) => line.startsWith("2 sessions run on lane A at"))).toBe(
      true,
    );
    const pulled = new Map(trace);
    pulled.set("B10/S1", { start: 6, handoff: 7, merge: 7, queue: "ops" });
    expect(broken(pulled)).toContain("B10/S1 is pulled before B03/S1 merges");
  });
});
