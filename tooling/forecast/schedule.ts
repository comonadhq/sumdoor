// The simulation behind the milestone forecast (programme.md §1, DZ-83): the sessions that have not
// merged are list-scheduled over the graph's queues, dependencies and concurrency steps, once per
// run, and each milestone's finish is read off the runs as P50 and P85. Time is in working days
// since 00:00 on the start date. Pure: it takes the graph, the merged sessions and the samples.
//   bun test tooling/forecast/schedule.test.ts
import { dateOfWorkingTime } from "./calendar";
import { expand, type Graph, type Milestone, QUEUES, type Queue, type Ticket } from "./graph";

export const RUNS = 2000;
export const SEED = 20261008;
// Source: programme.md §1 ("triangular(1.0, 1.4, 2.0) merged sessions per lane per working day",
// "Per-session CV is 0.5"), DZ-83.
export const PRIOR = { low: 1.0, mode: 1.4, high: 2.0, cv: 0.5 } as const;

/** One session's time in working days: its slot is taken for `occupancy`, its merge follows `latency` later. */
export type Pair = { occupancy: number; latency: number };
export type Basis = { kind: "prior" } | { kind: "measured"; pairs: Pair[]; overhead: number };
export type Timing = { start: number; handoff: number; merge: number; queue: Queue };
export type MilestoneForecast = {
  id: string;
  commitment: string;
  reached: boolean;
  p50: string | null;
  p85: string | null;
  chain: string | null;
};
export type NeedBy = { ticket: string; date: string | null; session: string | null };
export type Forecast = { milestones: MilestoneForecast[]; needBy: NeedBy[] };

// ── random draws ────────────────────────────────────────────────────────────────────────────────

/** A seeded generator of numbers in [0, 1). */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The value a triangular(low, mode, high) variable takes at the cumulative probability `u`. */
export function triangular(u: number, low: number, mode: number, high: number): number {
  const cut = (mode - low) / (high - low);
  if (u < cut) return low + Math.sqrt(u * (high - low) * (mode - low));
  return high - Math.sqrt((1 - u) * (high - low) * (high - mode));
}

/** A lognormal factor with mean 1 and coefficient of variation `cv`, from a standard normal `z`. */
export function lognormalFactor(z: number, cv: number): number {
  const variance = Math.log(1 + cv * cv);
  return Math.exp(z * Math.sqrt(variance) - variance / 2);
}

function oneOf(pairs: readonly Pair[], random: () => number): Pair {
  const pair = pairs[Math.floor(random() * pairs.length)];
  if (pair === undefined) throw new Error("the measured basis holds no sample");
  return pair;
}

function standardNormal(random: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

/**
 * The draws of one run. Prior: one throughput for the whole run, then each session's time is its
 * inverse times a lognormal factor. Measured: the samples are first resampled with replacement to
 * the same size, then each session takes one pair of that set, its occupancy times the overhead.
 */
export function drawRun(basis: Basis, random: () => number): () => Pair {
  if (basis.kind === "prior") {
    const rate = triangular(random(), PRIOR.low, PRIOR.mode, PRIOR.high);
    return () => ({
      occupancy: lognormalFactor(standardNormal(random), PRIOR.cv) / rate,
      latency: 0,
    });
  }
  const resampled = basis.pairs.map(() => oneOf(basis.pairs, random));
  return () => {
    const pair = oneOf(resampled, random);
    return { occupancy: pair.occupancy * basis.overhead, latency: pair.latency };
  };
}

/** The one pair every session takes in the run the critical chain is read from. */
export function typicalPair(basis: Basis): Pair {
  if (basis.kind === "prior") return { occupancy: 1 / PRIOR.mode, latency: 0 };
  const count = basis.pairs.length;
  if (count === 0) throw new Error("the measured basis holds no sample");
  const sum = (of: (pair: Pair) => number) =>
    basis.pairs.reduce((total, pair) => total + of(pair), 0);
  return {
    occupancy: (sum((pair) => pair.occupancy) / count) * basis.overhead,
    latency: sum((pair) => pair.latency) / count,
  };
}

/** The nearest-rank percentile of an ascending list: the value at rank ⌈percent × n / 100⌉. */
export function percentile(ascending: readonly number[], percent: number): number {
  const value = ascending[Math.max(1, Math.ceil((percent * ascending.length) / 100)) - 1];
  if (value === undefined) throw new Error("a percentile needs at least one value");
  return value;
}

// ── one run ─────────────────────────────────────────────────────────────────────────────────────

const WAITING = 0;
const RUNNING = 1;
const LANDING = 2;
const MERGED = 3;

type Node = {
  id: string;
  block: string;
  wave: number;
  /** Merged before the start. */
  done: boolean;
  needs: { reference: string; nodes: Node[] }[];
  deps: Node[];
  dependants: Node[];
  /** The queues that list it. */
  slots: Slot[];
  /** A pull session: `ops` may start it only once the pull's gate has merged. */
  pulled: boolean;
  /** One of the sessions the pull's gate waits for. */
  gate: boolean;
  occupancy: number;
  latency: number;
  state: number;
  unmet: number;
  start: number;
  handoff: number;
  merge: number;
  queue: Queue | null;
};
/** A queue during a run: `waiting` holds its sessions not yet started; while `ready` is 0 each of them waits for a dependency. */
type Slot = { key: Queue; nodes: Node[]; waiting: Node[]; ready: number; running: number };
type Plan = {
  nodes: Node[];
  /** The sessions a reference stands for; an Error naming `where` when it stands for none. */
  resolve: (reference: string, where: string) => Node[];
  slots: Slot[];
  steps: { cap: number; ops: number; until: Node[] }[];
  last: { cap: number; ops: number };
  pullAfter: Node[];
};

function prepare(graph: Graph, merged: ReadonlySet<string>): Plan {
  const nodes: Node[] = graph.sessions.map((session) => ({
    id: session.id,
    block: session.block,
    wave: session.wave,
    done: merged.has(session.id),
    needs: [],
    deps: [],
    dependants: [],
    slots: [],
    pulled: graph.pull.sessions.includes(session.id),
    gate: false,
    occupancy: 0,
    latency: 0,
    state: WAITING,
    unmet: 0,
    start: 0,
    handoff: 0,
    merge: 0,
    queue: null,
  }));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (byId.size !== nodes.length) {
    const twice = nodes.find((node) => byId.get(node.id) !== node);
    throw new Error(`${twice?.id} is in the graph twice`);
  }
  const nodeOf = (id: string, where: string): Node => {
    const node = byId.get(id);
    if (node === undefined) throw new Error(`${where}: ${id} is not a session of the graph`);
    return node;
  };
  const resolve = (reference: string, where: string): Node[] => {
    const ids = expand(reference, graph.sessions);
    if (ids.length === 0) throw new Error(`${where}: ${reference} is not a block of the graph`);
    return ids.map((id) => nodeOf(id, where));
  };
  for (const id of merged) nodeOf(id, "the merged sessions");
  for (const session of graph.sessions) {
    const node = nodeOf(session.id, "the graph");
    node.needs = session.deps.map((reference) => ({
      reference,
      nodes: resolve(reference, `${session.id} waits for`),
    }));
    node.deps = [...new Set(node.needs.flatMap((need) => need.nodes))];
    for (const dep of node.deps) dep.dependants.push(node);
  }
  const slots: Slot[] = QUEUES.map((key) => ({
    key,
    nodes: graph.queues[key].flatMap((id) => resolve(id, `queue ${key}`)),
    waiting: [],
    ready: 0,
    running: 0,
  }));
  for (const slot of slots) for (const node of slot.nodes) node.slots.push(slot);
  for (const node of nodes) {
    if (!node.done && node.slots.length === 0) throw new Error(`${node.id} is in no queue`);
  }
  const pullAfter = graph.pull.after.flatMap((reference) =>
    resolve(reference, "the ops pull waits for"),
  );
  for (const node of pullAfter) node.gate = true;
  const steps = graph.steps.map((step) => ({
    cap: step.cap,
    ops: step.ops,
    until: step.until.flatMap((reference) => resolve(reference, "a concurrency step waits for")),
  }));
  const last = steps.at(-1);
  if (last === undefined || last.until.length > 0) {
    throw new Error("the graph's last concurrency step must wait for nothing");
  }
  for (const step of steps) {
    if (!(step.cap >= 1 && step.ops >= 1)) {
      throw new Error(
        `a concurrency step needs a cap and an ops allowance of at least 1 (cap ${step.cap}, ops ${step.ops})`,
      );
    }
  }
  return {
    nodes,
    resolve,
    slots,
    steps,
    last,
    pullAfter,
  };
}

function stuck(plan: Plan): string {
  const pullShut = plan.pullAfter.filter((node) => node.state !== MERGED);
  const lines = plan.nodes
    .filter((node) => node.state === WAITING)
    .map((node) => {
      const waits = node.needs
        .filter((need) => need.nodes.some((dep) => dep.state !== MERGED))
        .map((need) => need.reference);
      if (waits.length === 0 && node.pulled) waits.push(...pullShut.map((gate) => gate.id));
      return `${node.id} waits for ${waits.join(", ") || "a slot no queue gives it"}`;
    });
  return `deadlock: no session is running and none can start — ${lines.join("; ")}`;
}

/** Runs every session that is not `done`, with the occupancy and latency already set on the nodes. */
function run(plan: Plan): void {
  let left = 0;
  for (const node of plan.nodes) {
    node.state = node.done ? MERGED : WAITING;
    node.start = 0;
    node.handoff = 0;
    node.merge = 0;
    node.queue = null;
    node.unmet = node.deps.filter((dep) => !dep.done).length;
    if (!node.done) left += 1;
  }
  for (const slot of plan.slots) {
    slot.waiting = slot.nodes.filter((node) => !node.done);
    slot.ready = slot.waiting.filter((node) => node.unmet === 0).length;
    slot.running = 0;
  }
  let gateLeft = plan.pullAfter.filter((node) => !node.done).length;
  let stepAt = 0;
  let running: Node[] = [];
  let landing: Node[] = [];
  let now = 0;
  const stepNow = () => {
    for (let step = plan.steps[stepAt]; step !== undefined; step = plan.steps[stepAt]) {
      if (step.until.some((node) => node.state !== MERGED)) return step;
      stepAt += 1;
    }
    return plan.last;
  };
  const startable = (slot: Slot): Node | null => {
    if (slot.ready === 0) return null;
    for (const node of slot.waiting) {
      if (node.unmet > 0) continue;
      if (slot.key === "ops" && node.pulled && gateLeft > 0) continue;
      return node;
    }
    return null;
  };
  while (left > 0) {
    for (let moved = true; moved; ) {
      moved = false;
      for (const node of running) {
        if (node.handoff > now) continue;
        node.state = LANDING;
        landing.push(node);
        for (const slot of node.slots) if (slot.key === node.queue) slot.running -= 1;
        moved = true;
      }
      if (moved) running = running.filter((node) => node.state === RUNNING);
      let merged = false;
      for (const node of landing) {
        if (node.merge > now) continue;
        node.state = MERGED;
        left -= 1;
        if (node.gate) gateLeft -= 1;
        for (const dependant of node.dependants) {
          dependant.unmet -= 1;
          if (dependant.unmet === 0) for (const slot of dependant.slots) slot.ready += 1;
        }
        merged = true;
      }
      if (merged) {
        landing = landing.filter((node) => node.state === LANDING);
        moved = true;
      }
      for (;;) {
        const step = stepNow();
        if (running.length >= step.cap) break;
        // The lower wave first, then ops, A, B, C: the order of `slots`.
        let next: { node: Node; slot: Slot } | null = null;
        for (const slot of plan.slots) {
          if (slot.running >= (slot.key === "ops" ? step.ops : 1)) continue;
          const node = startable(slot);
          if (node !== null && (next === null || node.wave < next.node.wave)) next = { node, slot };
        }
        if (next === null) break;
        const { node, slot } = next;
        node.state = RUNNING;
        node.queue = slot.key;
        node.start = now;
        node.handoff = now + node.occupancy;
        node.merge = node.handoff + node.latency;
        for (const listed of node.slots) {
          listed.waiting.splice(listed.waiting.indexOf(node), 1);
          listed.ready -= 1;
        }
        slot.running += 1;
        running.push(node);
        moved = true;
        // A session that takes no time hands off, and may merge, at this instant: before the next pick.
        if (node.occupancy === 0) break;
      }
    }
    if (left === 0) break;
    let next = Number.POSITIVE_INFINITY;
    for (const node of running) next = Math.min(next, node.handoff);
    for (const node of landing) next = Math.min(next, node.merge);
    if (next === Number.POSITIVE_INFINITY) throw new Error(stuck(plan));
    now = next;
  }
}

function setPairs(plan: Plan, pairOf: (id: string) => Pair): void {
  for (const node of plan.nodes) {
    if (node.done) continue;
    const pair = pairOf(node.id);
    if (!(pair.occupancy >= 0 && pair.latency >= 0)) {
      throw new Error(
        `${node.id}: occupancy ${pair.occupancy} and latency ${pair.latency} are not both times`,
      );
    }
    node.occupancy = pair.occupancy;
    node.latency = pair.latency;
  }
}

/**
 * One run: when each session that has not merged starts, frees its slot and merges, and on which
 * queue. `pairOf` is asked once per session, in the graph's order.
 */
export function simulate(
  graph: Graph,
  merged: ReadonlySet<string>,
  pairOf: (id: string) => Pair,
): Map<string, Timing> {
  const plan = prepare(graph, merged);
  setPairs(plan, pairOf);
  run(plan);
  const trace = new Map<string, Timing>();
  for (const node of plan.nodes) {
    if (node.done) continue;
    if (node.queue === null) throw new Error(`${node.id} never started`);
    trace.set(node.id, {
      start: node.start,
      handoff: node.handoff,
      merge: node.merge,
      queue: node.queue,
    });
  }
  return trace;
}

// ── the critical chain ──────────────────────────────────────────────────────────────────────────

/** What fixed a session's start: a dependency's merge, else the session that freed its slot or the cap. */
function fixedBy(plan: Plan, node: Node, seen: ReadonlySet<Node>): Node | null {
  if (node.start === 0) return null;
  const open = plan.nodes.filter((one) => !one.done && !seen.has(one));
  const dependency =
    node.deps.find(
      (dep) => open.includes(dep) && dep.merge === node.start && dep.block === node.block,
    ) ?? node.deps.find((dep) => open.includes(dep) && dep.merge === node.start);
  if (dependency !== undefined) return dependency;
  const freed = open.filter((one) => one.handoff === node.start);
  const cause =
    freed.filter((one) => one.queue === node.queue).at(-1) ??
    freed[0] ??
    open.find((one) => one.merge === node.start);
  if (cause === undefined) {
    throw new Error(`${node.id} starts at ${node.start} and nothing ends then`);
  }
  return cause;
}

/** `B04/S1–S5 → B05 → B07/S1`: a whole block by its id, a run of a block's sessions as a range. */
export function compressChain(graph: Graph, chain: readonly string[]): string {
  const parts: string[] = [];
  for (let at = 0; at < chain.length; ) {
    const block = chain[at]?.split("/")[0] ?? "";
    const order = graph.sessions.filter((one) => one.block === block).map((one) => one.id);
    let end = at;
    while (chain[end]?.split("/")[0] === block) end += 1;
    const group = chain.slice(at, end);
    at = end;
    if (group.length === order.length && order.every((id) => group.includes(id))) {
      parts.push(block);
      continue;
    }
    const runs: string[][] = [];
    for (const id of group) {
      const current = runs.at(-1);
      const previous = current?.at(-1);
      if (
        current !== undefined &&
        previous !== undefined &&
        order.indexOf(id) === order.indexOf(previous) + 1
      ) {
        current.push(id);
      } else {
        runs.push([id]);
      }
    }
    const name = (id: string | undefined) => id?.split("/")[1] ?? "";
    const names = runs.map((ids) =>
      ids.length === 1 ? name(ids[0]) : `${name(ids[0])}–${name(ids.at(-1))}`,
    );
    parts.push(`${block}/${names.join(", ")}`);
  }
  return parts.join(" → ");
}

function members(plan: Plan, references: readonly string[], where: string): Node[] {
  return references.flatMap((reference) => plan.resolve(reference, where));
}

/**
 * The critical chain of a milestone, earliest session first: from the milestone's last session in
 * the run where every session takes the typical pair, back through whatever fixed each start.
 * Empty when every member has merged.
 */
export function criticalChain(
  graph: Graph,
  merged: ReadonlySet<string>,
  basis: Basis,
  milestone: string,
): string[] {
  const found = graph.milestones.find((one) => one.id === milestone);
  if (found === undefined) throw new Error(`${milestone} is not a milestone of the graph`);
  const plan = prepare(graph, merged);
  runTypical(plan, basis);
  return chainOf(plan, members(plan, found.members, milestone));
}

/** The run the critical chain is read from: every session takes the typical pair. */
function runTypical(plan: Plan, basis: Basis): void {
  const pair = typicalPair(basis);
  setPairs(plan, () => pair);
  run(plan);
}

function chainOf(plan: Plan, of: Node[]): string[] {
  let last: Node | null = null;
  for (const node of of) {
    if (!node.done && (last === null || node.merge >= last.merge)) last = node;
  }
  const chain: Node[] = [];
  const seen = new Set<Node>();
  for (let node = last; node !== null; node = fixedBy(plan, node, seen)) {
    chain.push(node);
    seen.add(node);
  }
  return chain.reverse().map((node) => node.id);
}

// ── the forecast ────────────────────────────────────────────────────────────────────────────────

/**
 * P50 and P85 per milestone over `runs` runs, as dates from `start`, with each unreached
 * milestone's critical chain; and per ticket the P50 date of the earliest start among the sessions
 * it gates, with the session that is first in the most runs. Tickets never delay a session.
 */
export function forecast(
  graph: Graph,
  merged: ReadonlySet<string>,
  basis: Basis,
  start: string,
  options: { runs?: number; seed?: number } = {},
): Forecast {
  const runs = options.runs ?? RUNS;
  if (!(Number.isInteger(runs) && runs >= 1)) throw new Error(`${runs} is not a number of runs`);
  const plan = prepare(graph, merged);
  const random = mulberry32(options.seed ?? SEED);
  const open = (references: readonly string[], where: string) =>
    members(plan, references, where).filter((node) => !node.done);
  const milestones: { milestone: Milestone; open: Node[]; finishes: number[] }[] =
    graph.milestones.map((milestone) => ({
      milestone,
      open: open(milestone.members, milestone.id),
      finishes: [],
    }));
  const tickets: { ticket: Ticket; open: Node[]; starts: number[]; first: Map<Node, number> }[] =
    graph.tickets.map((ticket) => ({
      ticket,
      open: open(ticket.gates, ticket.code),
      starts: [],
      first: new Map(),
    }));
  for (let index = 0; index < runs; index += 1) {
    const draw = drawRun(basis, random);
    setPairs(plan, draw);
    run(plan);
    for (const one of milestones) {
      if (one.open.length > 0) one.finishes.push(Math.max(...one.open.map((node) => node.merge)));
    }
    for (const one of tickets) {
      let first: Node | null = null;
      for (const node of one.open) if (first === null || node.start < first.start) first = node;
      if (first === null) continue;
      one.starts.push(first.start);
      one.first.set(first, (one.first.get(first) ?? 0) + 1);
    }
  }
  runTypical(plan, basis);
  const date = (times: number[], percent: number, where: string) => {
    const time = percentile(
      [...times].sort((a, b) => a - b),
      percent,
    );
    try {
      return dateOfWorkingTime(start, time);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${where}, ${time.toFixed(1)} working days from ${start}: ${reason}`, {
        cause: error,
      });
    }
  };
  return {
    milestones: milestones.map(({ milestone, open, finishes }) => {
      const reached = open.length === 0;
      return {
        id: milestone.id,
        commitment: milestone.commitment,
        reached,
        p50: reached ? null : date(finishes, 50, `${milestone.id} P50`),
        p85: reached ? null : date(finishes, 85, `${milestone.id} P85`),
        chain: reached ? null : compressChain(graph, chainOf(plan, open)),
      };
    }),
    needBy: tickets.map(({ ticket, open, starts, first }) => {
      let session: Node | null = null;
      for (const node of open) {
        if ((first.get(node) ?? 0) > (session === null ? 0 : (first.get(session) ?? 0)))
          session = node;
      }
      return {
        ticket: ticket.code,
        date: starts.length === 0 ? null : date(starts, 50, `${ticket.code} need-by`),
        session: session?.id ?? null,
      };
    }),
  };
}
