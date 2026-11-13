import { type ControlId, inspectRecords, readRecordInput } from "./check";

type Mutation = {
  readonly name: string;
  readonly control: ControlId;
  readonly path: string;
  readonly from: string;
  readonly to: string;
};

const GLOSSARY = "docs/product/glossary.md";
const CONTEXT_MAP = "docs/product/domain/context-map.md";

const MUTATIONS: readonly Mutation[] = [
  {
    name: "glossary Inbox address aliases",
    control: "records-address-rows",
    path: GLOSSARY,
    from: '(ADR 0027). | "forwarding email", "mailbox" |',
    to: '(ADR 0027). | "forwarding email" |',
  },
  {
    name: "glossary Inbox address meaning before the new sentence",
    control: "records-address-rows",
    path: GLOSSARY,
    from: "Random, rotatable `{slug}@inbox.nech.ai` receiving address (D57). A retired",
    to: "Random `{slug}@inbox.nech.ai` receiving address (D57). A retired",
  },
  {
    name: "context-map Access Blocks cell",
    control: "records-address-rows",
    path: CONTEXT_MAP,
    from: "| B02, B04, B05, B06, B31, B34 |",
    to: "| B02, B04, B05, B06, B31 |",
  },
  {
    name: "context-map Access invariants before the new sentence",
    control: "records-address-rows",
    path: CONTEXT_MAP,
    from: "User → one Space, locale/tz/formats (D16).",
    to: "User → one Space (D16).",
  },
];

const input = readRecordInput();
const problems = MUTATIONS.flatMap((mutation) => {
  const text = input.current.get(mutation.path);
  if (text === undefined || text.split(mutation.from).length !== 2) {
    return [`${mutation.name}: the mutation does not apply once`];
  }
  const current = new Map(input.current).set(
    mutation.path,
    text.replace(mutation.from, mutation.to),
  );
  const caught = inspectRecords({ current, base: input.base }).some(
    (finding) => finding.control === mutation.control,
  );
  return caught ? [] : [`${mutation.name}: ${mutation.control} reports nothing`];
});
console.log(
  `[control:records-mutations] ${problems.length === 0 ? "pass" : `fail (${problems.length})`}`,
);
for (const problem of problems) console.log(`  ${problem}`);
process.exitCode = problems.length === 0 ? 0 : 1;
