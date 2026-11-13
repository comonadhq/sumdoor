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

const LOG = "docs/product/decision-log.md";
const ROW_0028 =
  "staging lists only the nightly fake Salt Edge refresh | Proposed | B16 | Platform · Connections |";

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
  {
    name: "a new Session line in the B14 Sessions list",
    control: "records-preserve",
    path: "docs/product/blocks/B14.md",
    from: "- **S8** Named tests I2 (incl.",
    to: "- **S9** An extra Session.\n- **S8** Named tests I2 (incl.",
  },
  {
    name: "the last cell of the programme ticket row",
    control: "records-preserve",
    path: "docs/product/programme.md",
    from: "→ B18/S5 | — |",
    to: "→ B18/S5 | B99 |",
  },
  {
    name: "a settled sentence of the decision-log section 1 lead",
    control: "records-preserve",
    path: LOG,
    from: "It closes P4.",
    to: "It closes P5.",
  },
  {
    name: "a settled clause of the decision-log Status values line",
    control: "records-preserve",
    path: LOG,
    from: "0003 money + schema source",
    to: "0003 money and schema source",
  },
  {
    name: "an extra ADR index row",
    control: "records-preserve",
    path: "docs/adr/README.md",
    from: ROW_0028,
    to: `${ROW_0028}\n| [0029](./0029-an-extra-record.md) | An extra record | Proposed | B99 | — |`,
  },
  {
    name: "a settled DZ-1 row",
    control: "records-preserve",
    path: LOG,
    from: "| DZ-1 | Destination = decisions locked",
    to: "| DZ-1 | Destination = decisions open",
  },
  {
    name: "the title of ADR 0003, which no record of this PR edits",
    control: "records-preserve",
    path: "docs/adr/0003-money-is-bigint-minor-units-with-an-fx-snapshot-and-sql-is-the-schema-source.md",
    from: "# 0003 — Money is `bigint` minor units",
    to: "# 0003 — Money is `numeric` minor units",
  },
  {
    name: "the title of ADR 0010, the process record",
    control: "records-preserve",
    path: "docs/adr/0010-adr-process.md",
    from: "# 0010 — ADRs carry a status legend",
    to: "# 0010 — ADRs carry no status legend",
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
