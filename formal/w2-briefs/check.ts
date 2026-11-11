import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkBriefShape } from "../../tooling/docs-check/briefs";
import { type Docs, readTree } from "../../tooling/docs-check/read";
import { londonDate } from "../../tooling/forecast/calendar";
import { parseBriefSessions } from "../../tooling/forecast/graph";

const root = resolve(import.meta.dir, "../..");
const blocks: readonly string[] = ["B14", "B15", "B16", "B17", "B18", "B19"];
const raw: unknown = JSON.parse(readFileSync(resolve(root, ".astack/proof.json"), "utf8"));
if (typeof raw !== "object" || raw === null || !("base" in raw) || typeof raw.base !== "string")
  throw new Error("proof base is missing");
const base = raw.base;
if (!/^[a-f0-9]{40}$/.test(base)) throw new Error("proof base is not a commit pin");
const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
const paths = git("ls-tree", "-r", "--name-only", base, "docs/product")
  .trim()
  .split("\n")
  .filter((path) => path.endsWith(".md"));
const original: Docs = new Map(paths.map((path) => [path, git("show", `${base}:${path}`)]));
const current = readTree(root).docs;
const today = londonDate(Date.now());

interface BoardInput {
  readonly current: Docs;
  readonly original: Docs;
  readonly date: string;
}
type Diagnostics = ReturnType<typeof checkBriefShape>;

function inspectBoard(input: BoardInput): Diagnostics {
  const { current: docs, original: before, date } = input;
  const problems = [...checkBriefShape(docs, date)];
  if (problems.length > 0) return problems;
  const allIssues: string[] = [];
  for (const block of blocks) {
    const path = `docs/product/blocks/${block}.md`;
    const text = docs.get(path);
    const old = before.get(path);
    if (text === undefined || old === undefined) {
      problems.push(`${block}: missing current or BASE brief`);
      continue;
    }
    const oldRow = old.split("\n").find((line) => line.startsWith(`| milestone \`${block}\``));
    const newRow = text.split("\n").find((line) => line.startsWith(`| milestone \`${block}\``));
    if (oldRow === undefined || newRow === undefined) {
      problems.push(`${block}: missing ledger row`);
      continue;
    }
    const beforeCells = oldRow.split(" | ");
    const currentCells = newRow.split(" | ");
    if ([3, 4, 7].some((index) => beforeCells[index] !== currentCells[index]))
      problems.push(`${block}: placement, estimate or completion changed`);
    if (/^- \[x\] /m.test(text)) problems.push(`${block}: a future checkpoint is marked complete`);
    const handles = parseBriefSessions(block, text);
    const oldHandles = parseBriefSessions(block, old);
    if (block === "B16" && !text.includes("S8b before S8"))
      problems.push("B16: the clock must precede health");
    if (JSON.stringify([...handles].sort()) !== JSON.stringify([...oldHandles].sort()))
      problems.push(`${block}: Session identities changed`);
    const issues = [...(currentCells[0] ?? "").matchAll(/\b(S\d+[a-z]?) #(\d+)\b/g)];
    if (JSON.stringify(issues.map((match) => match[1])) !== JSON.stringify(handles))
      problems.push(`${block}: Session issue bindings differ`);
    allIssues.push(...issues.flatMap((match) => match[2] ?? []));
    const sessionSection = text.split("## Sessions")[1]?.split("## Open questions")[0] ?? "";
    for (const section of sessionSection.split(/^### /m).slice(1)) {
      const handle = /^(S\d+[a-z]?) — /.exec(section)?.[1];
      const files = section.split("\n").find((line) => line.startsWith("- **Files:**")) ?? "";
      const paths = [...files.matchAll(/`([^`]+)`/g)].flatMap((match) => match[1] ?? []);
      for (const path of paths) {
        const schema = /^packages\/supabase\/supabase\/schemas\/\d{2}_(.+\.sql)$/.exec(path)?.[1];
        if (schema === undefined) continue;
        if (
          !paths.some(
            (candidate) =>
              candidate.startsWith("packages/supabase/supabase/migrations/") &&
              candidate.endsWith(`_${schema}`),
          )
        )
          problems.push(`${block}/${handle}: Files omit the migration for ${schema}`);
      }
    }
  }
  if (new Set(allIssues).size !== allIssues.length) problems.push("Session issues are duplicated");
  const dates = (text: string) =>
    text.split("\n").flatMap((line) => {
      const key = /^\| \*\*(M[0-6]|W[0-5])\b/.exec(line)?.[1];
      if (key === undefined) return [];
      const cells = line.split(" | ");
      return [[key, cells[key.startsWith("M") ? 2 : 1]]];
    });
  const originalDates = dates(before.get("docs/product/programme.md") ?? "");
  if (originalDates.length !== 13) throw new Error("BASE calendar projection is incomplete");
  if (
    JSON.stringify(dates(docs.get("docs/product/programme.md") ?? "")) !==
    JSON.stringify(originalDates)
  )
    problems.push("Wave dates or milestone commitments changed");
  const decisions = docs.get("docs/product/decision-log.md") ?? "";
  if (!/\| DS-187 \|[^\n]*independent review[^\n]*regression fail/.test(decisions))
    problems.push("reviewed eval policy is missing");
  if (!/\| DS-188 \|[^\n]*permanently unavailable[^\n]*no Space or email link/.test(decisions))
    problems.push("address retirement policy is missing");
  if (!/\| DS-189 \|[^\n]*first matching Rule[^\n]*locked fields preserved/.test(decisions))
    problems.push("first matching Rule policy is missing");
  const inbox = docs.get("docs/product/blocks/B19.md") ?? "";
  if (!inbox.includes("T42 for S6 and S7"))
    problems.push("B19: address allocator prerequisite is absent");
  for (const [path, prefix] of [
    ["docs/product/blocks/B19.md", "| C-S1 "],
    ["docs/PRIVACY.md", "| `inbox_items` |"],
  ] as const) {
    const retention = docs
      .get(path)
      ?.split("\n")
      .find((line) => line.startsWith(prefix));
    if (retention === undefined || !/`objects` = (?:the )?`file_paths`/.test(retention))
      problems.push(`${path}: Inbox retention objects must use file_paths`);
  }
  const contexts = docs.get("docs/product/domain/context-map.md") ?? "";
  const inboxContext = contexts
    .split("\n")
    .find((line) => line.startsWith("| **Inbox & Documents** |"));
  if (inboxContext === undefined || inboxContext.includes("`message_id` unique"))
    problems.push("Inbox identity: a message may contain several document items");
  const received = docs
    .get("docs/product/domain/events.md")
    ?.split("\n")
    .find((line) => line.startsWith("| `inbox.received` |"));
  if (received?.split(" | ").at(-1) !== "`inboxItemId` + `correlationId` |")
    problems.push("Inbox events: document delivery identity must include its item and correlation");
  for (const event of ["space.created", "inbox.address_rotated"]) {
    const payload = docs
      .get("docs/product/domain/events.md")
      ?.split("\n")
      .find((line) => line.startsWith(`| \`${event}\` |`))
      ?.split(" | ")[2];
    if (payload === undefined || /inboxSlug|oldSlugHash|newSlugHash/.test(payload))
      problems.push(`Inbox address privacy: ${event} payload must omit address values and hashes`);
  }
  return problems;
}

assert.deepEqual(inspectBoard({ current: current, original, date: today }), []);
console.log(
  "[control:w2-complete] current briefs preserve their ledger projections and real issue bindings",
);
const baseProblems = checkBriefShape(original, today).filter((problem) =>
  blocks.some((block) => problem.startsWith(`docs/product/blocks/${block}.md:`)),
);
assert.deepEqual(
  baseProblems.map((problem) => problem.split(":")[0]),
  blocks.map((block) => `docs/product/blocks/${block}.md`),
);
const firstPath = "docs/product/blocks/B14.md";
const first = current.get(firstPath);
if (first === undefined) throw new Error("B14 is absent");
const head = first.indexOf("### S1 — ");
const gateStart = first.indexOf("- **Gate:**", head);
const gateEnd = first.indexOf("\n", gateStart);
if (head < 0 || gateStart < 0 || gateEnd < 0) throw new Error("S1 control seam is absent");
const missingGate = new Map(current);
missingGate.set(firstPath, first.slice(0, gateStart) + first.slice(gateEnd + 1));
const line = first.slice(0, head).split("\n").length;
assert.deepEqual(inspectBoard({ current: missingGate, original, date: today }), [
  `${firstPath}:${line}: S1 has no "- **Gate:**" bullet`,
]);
const falseCompletion = new Map(current);
falseCompletion.set(firstPath, first.replace("- [ ] 3a Service", "- [x] 3a Service"));
assert.deepEqual(inspectBoard({ current: falseCompletion, original, date: today }), [
  "B14: a future checkpoint is marked complete",
]);
console.log(
  "[control:w2-negative] BASE, missing-Gate and false-completion controls refuse for their declared reasons",
);
const missingPolicy = new Map(current);
missingPolicy.set(
  "docs/product/decision-log.md",
  (current.get("docs/product/decision-log.md") ?? "").replace(/^\| DS-188 \|.*\n/m, ""),
);
assert.deepEqual(inspectBoard({ current: missingPolicy, original, date: today }), [
  "address retirement policy is missing",
]);
assert.deepEqual(inspectBoard({ current: current, original, date: today }), []);
console.log("[control:w2-policies] required owner decisions survive and restored documents pass");
const singularObjects = new Map(current);
for (const path of ["docs/product/blocks/B19.md", "docs/PRIVACY.md"]) {
  const text = singularObjects.get(path);
  if (text === undefined) throw new Error(`${path}: document is absent`);
  singularObjects.set(path, text.replace(/(`objects` = (?:the )?)`file_paths`/, "$1`file_path`"));
}
assert.deepEqual(inspectBoard({ current: singularObjects, original, date: today }), [
  "docs/product/blocks/B19.md: Inbox retention objects must use file_paths",
  "docs/PRIVACY.md: Inbox retention objects must use file_paths",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-retention] plural object paths survive the original-plus-preview contract",
);
const messageEvents = new Map(current);
const eventsPath = "docs/product/domain/events.md";
const events = current.get(eventsPath);
if (events === undefined) throw new Error("event catalogue is absent");
messageEvents.set(
  eventsPath,
  events.replace(
    /^(\| `inbox\.received` \|.*)\| `inboxItemId` \+ `correlationId` \|$/m,
    "$1| `messageId` |",
  ),
);
assert.deepEqual(inspectBoard({ current: messageEvents, original, date: today }), [
  "Inbox events: document delivery identity must include its item and correlation",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-document-events] two documents in one callback retain distinct delivery keys",
);
const linkedReservation = new Map(current);
linkedReservation.set(
  eventsPath,
  events.replace(
    /^(\| `inbox\.address_rotated` \|[^\n]+? \| )`rotatedAt`( \|)/m,
    "$1`oldSlugHash`, `rotatedAt`$2",
  ),
);
assert.deepEqual(inspectBoard({ current: linkedReservation, original, date: today }), [
  "Inbox address privacy: inbox.address_rotated payload must omit address values and hashes",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-address-events] published creation and rotation payloads omit the declared address fields",
);
const missingMigration = new Map(current);
const merchantsPath = "docs/product/blocks/B18.md";
const merchants = current.get(merchantsPath);
if (merchants === undefined) throw new Error("B18 is absent");
missingMigration.set(
  merchantsPath,
  merchants.replace(/, `packages\/supabase\/supabase\/migrations\/[^`]+_merchants\.sql`/, ""),
);
assert.deepEqual(inspectBoard({ current: missingMigration, original, date: today }), [
  "B18/S1: Files omit the migration for merchants.sql",
]);
assert.deepEqual(inspectBoard({ current, original, date: today }), []);
console.log(
  "[control:w2-migrations] every declared schema file has its own replay migration in the fence",
);
