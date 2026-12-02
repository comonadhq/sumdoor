// Measured samples for the milestone forecast (programme.md §1, DZ-83): what each merged session
// took, read from `git log origin/main` and GitHub. A session occupies its slot from its
// `started by` claim comment to its `## Hand-off` comment and holds its dependants until its
// squash; both are working time. The top half is pure and takes recorded records; the readers at
// the bottom shell out to `git` and `gh` (GH_TOKEN from the environment) and fail on any failed call.
//   bun test tooling/forecast/samples.test.ts
import { spawnSync } from "node:child_process";

import { gitEnv } from "../never-name";
import { CALENDAR, type Calendar, londonDate, workingTime } from "./calendar";
import type { Basis } from "./schedule";

export const REPOSITORY = "comonadhq/sumdoor";
// Source: programme.md §1 ("once six sessions have merged, `bun run forecast` replaces the prior
// with measured samples").
export const MEASURED_FROM = 6;
// Source: ticket T25 (#228: "resample measured samples (the latest 20 once 20 exist)").
export const LATEST = 20;
export const TICKET_LABELS = [
  "wayfinder:task",
  "wayfinder:research",
  "wayfinder:grilling",
  "wayfinder:prototype",
] as const;

export type Comment = { createdAt: string; body: string };
export type Pull = {
  number: number;
  title: string;
  body: string;
  headRefName: string;
  mergedAt: string;
  comments: Comment[];
  firstCommitAt: string | null;
};
export type Issue = { number: number; comments: Comment[] };
export type TicketIssue = { number: number; title: string; state: string };
export type Records = {
  sessions: { session: string; pull: Pull; issue: Issue | null }[];
  spine: { pull: Pull; issue: Issue | null }[];
  tickets: TicketIssue[];
};
/** One merged session: `occupancy` is claim to hand-off, `latency` hand-off to merge, in working days. */
export type Sample = {
  session: string;
  pull: number;
  claimedAt: string;
  handedOffAt: string;
  mergedAt: string;
  occupancy: number;
  latency: number;
};
export type Unsampled = { session: string; pull: number; reason: string };
/** A merged spine or board PR: `occupancy` is the working time it held a slot. */
export type SpineSample = {
  pull: number;
  startedAt: string;
  endedAt: string;
  mergedAt: string;
  occupancy: number;
};

// ── pure ────────────────────────────────────────────────────────────────────────────────────────

function instant(iso: string, where: string): number {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) throw new Error(`${where}: "${iso}" is not a timestamp`);
  return at;
}

/** The merged sessions and spine PRs named by the subjects of `git log origin/main --format=%s`. */
export function mergedSubjects(log: string): {
  sessions: { session: string; pull: number }[];
  spine: number[];
} {
  const sessions: { session: string; pull: number }[] = [];
  const spine: number[] = [];
  for (const subject of log.split("\n")) {
    const session = /^(B\d{2}[a-z]?\/S\d+[a-z]?) — .* \(#(\d+)\)$/.exec(subject);
    if (session?.[1] !== undefined)
      sessions.push({ session: session[1], pull: Number(session[2]) });
    const spinePull = /^S0 — .* \(#(\d+)\)$/.exec(subject)?.[1];
    if (spinePull !== undefined) spine.push(Number(spinePull));
  }
  return { sessions, spine };
}

/** The issue a PR body names in its first line, `Part of #<n>`. */
export function partOf(body: string): number | null {
  const issue = /^Part of #(\d+)$/.exec(body.split("\n")[0]?.trim() ?? "")?.[1];
  return issue === undefined ? null : Number(issue);
}

const firstLine = (body: string) => body.split("\n")[0] ?? "";

/**
 * Whether `body` names the branch. `<branch>-earlier`, `x-<branch>`, `<branch>.2` and
 * `<branch>/again` do not name it. A full stop before a space or the end of the body closes a
 * sentence: a branch name does not end in one.
 */
function names(body: string, branch: string): boolean {
  const inName = /[\w./-]/;
  for (let at = body.indexOf(branch); at !== -1; at = body.indexOf(branch, at + 1)) {
    const before = body[at - 1] ?? " ";
    const rest = body.slice(at + branch.length);
    const whole = /^\.(?:\s|$)/.test(rest) || !inName.test(rest[0] ?? " ");
    if (!inName.test(before) && whole) return true;
  }
  return false;
}

const claims = (issue: Issue) =>
  issue.comments.filter((comment) => comment.body.startsWith("started by "));

const handOff = (comments: Comment[]) =>
  comments.find((comment) => firstLine(comment.body).startsWith("## Hand-off"));

export function sessionSample(
  record: Records["sessions"][number],
  calendar: Calendar = CALENDAR,
): Sample | Unsampled {
  const { session, pull, issue } = record;
  const none = (reason: string): Unsampled => ({ session, pull: pull.number, reason });
  if (issue === null) return none(`the first line of PR #${pull.number} is not "Part of #<issue>"`);
  const claimed =
    claims(issue).find((comment) => names(comment.body, pull.headRefName)) ?? claims(issue)[0];
  if (claimed === undefined) return none(`issue #${issue.number} has no \`started by\` comment`);
  const handed = handOff(issue.comments);
  if (handed === undefined) return none(`issue #${issue.number} has no \`## Hand-off\` comment`);
  const where = `${session} (#${pull.number})`;
  const from = instant(claimed.createdAt, where);
  const middle = instant(handed.createdAt, where);
  const to = instant(pull.mergedAt, where);
  if (!(from <= middle && middle <= to)) {
    return none(
      `its claim (${claimed.createdAt}), hand-off (${handed.createdAt}) and merge (${pull.mergedAt}) are out of order`,
    );
  }
  return {
    session,
    pull: pull.number,
    claimedAt: claimed.createdAt,
    handedOffAt: handed.createdAt,
    mergedAt: pull.mergedAt,
    occupancy: workingTime(from, middle, calendar),
    latency: workingTime(middle, to, calendar),
  };
}

/**
 * A spine or board PR's slot time: from the `started by ` comment on its issue that names its
 * branch, else its first commit, to its first `## Hand-off` comment or its merge, whichever is
 * earlier.
 */
export function spineSample(
  record: Records["spine"][number],
  calendar: Calendar = CALENDAR,
): SpineSample {
  const { pull, issue } = record;
  const claimed = issue === null ? [] : claims(issue);
  const startedAt =
    claimed.find((comment) => names(comment.body, pull.headRefName))?.createdAt ??
    pull.firstCommitAt;
  if (startedAt === null) {
    throw new Error(`PR #${pull.number} has neither a \`started by\` comment nor a commit`);
  }
  const where = `PR #${pull.number}`;
  const handedAt = handOff(pull.comments)?.createdAt;
  const endedAt =
    handedAt !== undefined && instant(handedAt, where) <= instant(pull.mergedAt, where)
      ? handedAt
      : pull.mergedAt;
  const from = instant(startedAt, where);
  const to = instant(endedAt, where);
  if (from > to) {
    throw new Error(`${where} ends (${endedAt}) before it starts (${startedAt})`);
  }
  return {
    pull: pull.number,
    startedAt,
    endedAt,
    mergedAt: pull.mergedAt,
    occupancy: workingTime(from, to, calendar),
  };
}

/** The records merged on or before the London date `asOf`. */
export function mergedBy(records: Records, asOf: string): Records {
  const by = (pull: Pull) => londonDate(instant(pull.mergedAt, `PR #${pull.number}`)) <= asOf;
  return {
    sessions: records.sessions.filter((record) => by(record.pull)),
    spine: records.spine.filter((record) => by(record.pull)),
    tickets: records.tickets,
  };
}

export function measure(
  records: Records,
  calendar: Calendar = CALENDAR,
): { samples: Sample[]; unsampled: Unsampled[]; spine: SpineSample[] } {
  const samples: Sample[] = [];
  const unsampled: Unsampled[] = [];
  for (const record of records.sessions) {
    const result = sessionSample(record, calendar);
    if ("reason" in result) unsampled.push(result);
    else samples.push(result);
  }
  return {
    samples,
    unsampled,
    spine: records.spine.map((record) => spineSample(record, calendar)),
  };
}

/** The samples a forecast uses: the latest `LATEST` by merge time, or all of them while fewer exist. */
export function samplesInUse(samples: readonly Sample[]): Sample[] {
  const byMerge = [...samples].sort(
    (a, b) => instant(a.mergedAt, a.session) - instant(b.mergedAt, b.session),
  );
  return byMerge.slice(-LATEST);
}

/**
 * 1 + spine slot time over session occupancy, both over the PRs merged between the earliest claim
 * and the latest merge of `used`: the spine PRs of `spine` and the sessions of `samples`, in use or
 * not. 1 when that occupancy is zero.
 */
export function overheadFactor(
  used: readonly Sample[],
  samples: readonly Sample[],
  spine: readonly SpineSample[],
): number {
  const from = Math.min(...used.map((sample) => instant(sample.claimedAt, sample.session)));
  const to = Math.max(...used.map((sample) => instant(sample.mergedAt, sample.session)));
  const inWindow = (mergedAt: string, where: string) => {
    const merged = instant(mergedAt, where);
    return from <= merged && merged <= to;
  };
  const sessions = samples
    .filter((sample) => inWindow(sample.mergedAt, sample.session))
    .reduce((total, sample) => total + sample.occupancy, 0);
  if (sessions === 0) return 1;
  const overhead = spine
    .filter((one) => inWindow(one.mergedAt, `PR #${one.pull}`))
    .reduce((total, one) => total + one.occupancy, 0);
  return 1 + overhead / sessions;
}

/** The prior below `MEASURED_FROM` samples; from there the samples in use and their overhead factor. */
export function basisOf(samples: readonly Sample[], spine: readonly SpineSample[]): Basis {
  if (samples.length < MEASURED_FROM) return { kind: "prior" };
  const used = samplesInUse(samples);
  return {
    kind: "measured",
    pairs: used.map((sample) => ({ occupancy: sample.occupancy, latency: sample.latency })),
    overhead: overheadFactor(used, samples, spine),
  };
}

/** Which of `codes` have an open issue, and which have none; a code is a title's text before ` — `. */
export function ticketStates(
  tickets: readonly TicketIssue[],
  codes: readonly string[],
): { open: string[]; unknown: string[] } {
  const states = new Map<string, string[]>();
  for (const ticket of tickets) {
    const code = ticket.title.split(" — ")[0] ?? ticket.title;
    states.set(code, [...(states.get(code) ?? []), ticket.state]);
  }
  return {
    open: codes.filter((code) => states.get(code)?.includes("OPEN") === true),
    unknown: codes.filter((code) => !states.has(code)),
  };
}

// ── readers ─────────────────────────────────────────────────────────────────────────────────────

/** Runs a command and returns what it printed. */
export type Run = (command: string, args: string[]) => string;

/** A `Run` in `cwd`; a command that cannot start or exits non-zero is an Error naming the command. */
export function commandIn(cwd: string): Run {
  return (command, args) => {
    const line = [command, ...args].join(" ");
    const result = spawnSync(command, args, {
      cwd,
      encoding: "utf8",
      env: command === "git" ? gitEnv() : process.env,
      maxBuffer: 256 * 1024 * 1024,
    });
    if (result.error !== undefined) throw new Error(`${line}: ${result.error.message}`);
    if (result.status !== 0) {
      throw new Error(`${line} exited ${result.status}: ${result.stderr.trim()}`);
    }
    return result.stdout;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function json(run: Run, args: string[]): { value: unknown; line: string } {
  const line = ["gh", ...args].join(" ");
  const printed = run("gh", args);
  try {
    const value: unknown = JSON.parse(printed);
    return { value, line };
  } catch (error) {
    throw new Error(`${line} did not print JSON: ${String(error)}`);
  }
}

function field(record: Record<string, unknown>, name: string, where: string): string {
  const value = record[name];
  if (typeof value !== "string") throw new Error(`${where}: ${name} is not a string`);
  return value;
}

function comments(record: Record<string, unknown>, where: string): Comment[] {
  const list = record.comments;
  if (!Array.isArray(list)) throw new Error(`${where}: comments is not a list`);
  return list.map((one: unknown, index) => {
    if (!isRecord(one)) throw new Error(`${where}: comments[${index}] is not an object`);
    return {
      createdAt: field(one, "createdAt", `${where}: comments[${index}]`),
      body: field(one, "body", `${where}: comments[${index}]`),
    };
  });
}

function readPull(run: Run, number: number): Pull {
  const fields = "number,title,body,headRefName,mergedAt,comments,commits";
  const { value, line } = json(run, [
    "pr",
    "view",
    String(number),
    "-R",
    REPOSITORY,
    "--json",
    fields,
  ]);
  if (!isRecord(value)) throw new Error(`${line}: not an object`);
  if (value.mergedAt === null) {
    throw new Error(
      `${line}: PR #${number} is on origin/main's log and GitHub reports it unmerged`,
    );
  }
  const commits: unknown = value.commits;
  if (!Array.isArray(commits)) throw new Error(`${line}: commits is not a list`);
  const first: unknown = commits[0];
  return {
    number,
    title: field(value, "title", line),
    body: field(value, "body", line),
    headRefName: field(value, "headRefName", line),
    mergedAt: field(value, "mergedAt", line),
    comments: comments(value, line),
    firstCommitAt: isRecord(first) ? field(first, "committedDate", `${line}: commits[0]`) : null,
  };
}

function readIssue(run: Run, number: number): Issue {
  const { value, line } = json(run, [
    "issue",
    "view",
    String(number),
    "-R",
    REPOSITORY,
    "--json",
    "number,comments",
  ]);
  if (!isRecord(value)) throw new Error(`${line}: not an object`);
  return { number, comments: comments(value, line) };
}

function readTickets(run: Run, label: string): TicketIssue[] {
  const { value, line } = json(run, [
    "issue",
    "list",
    "-R",
    REPOSITORY,
    "--label",
    label,
    "--state",
    "all",
    "--limit",
    "1000",
    "--json",
    "number,title,state",
  ]);
  if (!Array.isArray(value)) throw new Error(`${line}: not a list`);
  return value.map((one: unknown, index) => {
    if (!isRecord(one) || typeof one.number !== "number") {
      throw new Error(`${line}: [${index}] is not an issue`);
    }
    return {
      number: one.number,
      title: field(one, "title", `${line}: [${index}]`),
      state: field(one, "state", `${line}: [${index}]`),
    };
  });
}

/** Everything the forecast reads from git and GitHub: merged sessions, spine PRs and ticket issues. */
export function readRecords(run: Run): Records {
  const subjects = mergedSubjects(run("git", ["log", "origin/main", "--format=%s"]));
  const issues = new Map<number, Issue>();
  const withIssue = (number: number) => {
    const pull = readPull(run, number);
    const named = partOf(pull.body);
    if (named === null) return { pull, issue: null };
    const issue = issues.get(named) ?? readIssue(run, named);
    issues.set(named, issue);
    return { pull, issue };
  };
  return {
    sessions: subjects.sessions.map((one) => ({ session: one.session, ...withIssue(one.pull) })),
    spine: subjects.spine.map(withIssue),
    tickets: TICKET_LABELS.flatMap((label) => readTickets(run, label)),
  };
}
