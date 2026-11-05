import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { type Section, sectionAt } from "../../tooling/markdown";

const path = "docs/product/blocks/B03.md";
const base = execFileSync("git", ["show", `fa07e201fa1fe6a02145ed39a54e9ddb2586665f:${path}`], {
  encoding: "utf8",
});
const text = readFileSync(process.argv[2] ?? path, "utf8");
const board: Section = sectionAt(
  text,
  /^## Board correction: S2 scanner evidence after PR #388$/,
  path,
);
const record = board.lines.join("\n");
assert.equal(text.slice(0, base.length), base, "the complete original brief must remain unchanged");
assert.match(record, /After this board correction and PR #389 merge/);
assert.match(record, /minimum two and maximum two iterations/);
assert.match(record, /one renewed PR #388 run/);
assert.match(record, /immutable first-review pins and carried ledger stay unchanged/i);
assert.match(record, /No old stop is rewritten and no automatic extra run follows/);
assert.match(record, /another recurrence remains an unclean stop/);
assert.match(
  record,
  /All R1 controls, findings, raw reports, and recurrence records remain intact/,
);
console.log(
  "[control:board-admission] unique board record preserves the original brief and resolves the renewal prerequisites, cap, and history",
);
