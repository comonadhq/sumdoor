import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Edge, parseBriefSessions, parseDependsOn, parseLedger } from "./forecast/graph";
import { REPO_ROOT } from "./never-name";

const BASE = "249c82d17a3dd2cbf4870a4db6d295cee3bdd145";

const ticket = (on: string, gates: string[]): Edge => ({
  kind: "ticket",
  on,
  gates,
  qualified: true,
});
const session = (on: string, gates: string[]): Edge => ({
  kind: "session",
  on,
  gates,
  qualified: true,
});

const ADDED_EDGES: Readonly<Record<string, readonly Edge[]>> = {
  B14: [ticket("T43", ["S3"]), session("B18/S1", ["S4"])],
  B15: [ticket("T43", ["S2"])],
  B16: [ticket("T45", ["S8b"])],
  B17: [ticket("T44", ["S8"])],
  B18: [
    session("B14/S5", ["S3"]),
    ticket("T43", ["S3"]),
    ticket("T46", ["S5"]),
    ticket("T45", ["S6"]),
  ],
  B19: [ticket("T43", ["S5b"]), ticket("T42", ["S6", "S7"])],
};

function at(ref: string, path: string): string {
  const result = Bun.spawnSync(["git", "-C", REPO_ROOT, "show", `${ref}:${path}`]);
  if (result.exitCode !== 0) throw new Error(`Cannot read ${ref}:${path}`);
  return result.stdout.toString();
}

function current(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

function row(text: string, key: string): string {
  const found = text.split("\n").find((line) => line.startsWith(`| ${key} |`));
  if (found === undefined) throw new Error(`Missing ${key}`);
  return found;
}

test("B03 corrections preserve recorded decisions and domain identifiers [control:B03-domain]", () => {
  const log = "docs/product/decision-log.md";
  expect(
    createHash("sha256")
      .update(row(current(log), "DZ-91"))
      .digest("hex"),
  ).toBe("e6ddb78b391bddd02ed39b39bcfa3a28a65abc5fda8a67af5dcaecb0c283fb7b");
  expect(row(current(log), "DZ-92")).toBe(row(at(BASE, log), "DZ-92"));
  const model = current("docs/product/domain/model.md");
  const transaction = row(model, "`transactions`");
  expect(transaction).toContain("`pending\\|posted\\|excluded\\|needs_review`");
  const dependencies = (text: string) =>
    parseLedger(text).map(({ block, dependsOn }) => ({
      block,
      dependencies: parseDependsOn(
        block,
        dependsOn,
        parseBriefSessions(block, current(`docs/product/blocks/${block}.md`)),
      ),
    }));
  const programme = "docs/product/programme.md";
  const projected = dependencies(at(BASE, programme)).map((entry) => ({
    ...entry,
    dependencies: [...entry.dependencies, ...(ADDED_EDGES[entry.block] ?? [])],
  }));
  expect(dependencies(current(programme))).toEqual(projected);
  const design = "docs/product/design-system.md";
  const neutral = (text: string) =>
    text.split("\n").find((line) => line.startsWith("| `neutral` |") && line.includes("excluded"));
  const expected = neutral(at(BASE, design));
  if (expected === undefined) throw new Error("The source has no neutral status identifiers");
  expect(neutral(current(design))?.replaceAll("`", "")).toBe(expected.replaceAll("`", ""));
});
