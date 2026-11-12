import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBriefSessions, parseDependsOn, parseLedger } from "./forecast/graph";
import { REPO_ROOT } from "./never-name";

const BASE = "249c82d17a3dd2cbf4870a4db6d295cee3bdd145";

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
  const expectedDependencies = dependencies(at(BASE, programme)).map((entry): typeof entry => {
    if (entry.block === "B14")
      return {
        ...entry,
        dependencies: [
          ...entry.dependencies,
          { kind: "ticket", on: "T43", gates: ["S3"], qualified: true },
          { kind: "session", on: "B18/S1", gates: ["S4"], qualified: true },
        ],
      };
    if (entry.block === "B15")
      return {
        ...entry,
        dependencies: [
          ...entry.dependencies,
          { kind: "session", on: "B17/S1", gates: ["S2"], qualified: true },
          { kind: "ticket", on: "T43", gates: ["S2"], qualified: true },
        ],
      };
    if (entry.block === "B16")
      return {
        ...entry,
        dependencies: [
          ...entry.dependencies,
          { kind: "ticket", on: "T45", gates: ["S8b"], qualified: true },
        ],
      };
    if (entry.block === "B17")
      return {
        ...entry,
        dependencies: [
          ...entry.dependencies,
          { kind: "ticket", on: "T40", gates: ["S3", "S4", "S5", "S6"], qualified: true },
          { kind: "ticket", on: "T44", gates: ["S8"], qualified: true },
        ],
      };
    if (entry.block === "B18")
      return {
        ...entry,
        dependencies: [
          ...entry.dependencies,
          { kind: "session", on: "B14/S5", gates: ["S3"], qualified: true },
          { kind: "ticket", on: "T33", gates: ["S3"], qualified: true },
          { kind: "ticket", on: "T43", gates: ["S3"], qualified: true },
          { kind: "ticket", on: "T46", gates: ["S5"], qualified: true },
          { kind: "ticket", on: "T45", gates: ["S6"], qualified: true },
        ],
      };
    if (entry.block === "B19")
      return {
        ...entry,
        dependencies: [
          ...entry.dependencies,
          { kind: "ticket", on: "T42", gates: ["S6", "S7"], qualified: true },
          { kind: "ticket", on: "T33", gates: ["S4"], qualified: true },
          { kind: "ticket", on: "T43", gates: ["S5b"], qualified: true },
          { kind: "session", on: "B11/S4", gates: ["S5b"], qualified: true },
          { kind: "session", on: "B16/S9", gates: ["S5b"], qualified: true },
          { kind: "session", on: "B16/S10", gates: ["S7"], qualified: true },
        ],
      };
    return entry;
  });
  expect(dependencies(current(programme))).toEqual(expectedDependencies);
  const design = "docs/product/design-system.md";
  const neutral = (text: string) =>
    text.split("\n").find((line) => line.startsWith("| `neutral` |") && line.includes("excluded"));
  const expected = neutral(at(BASE, design));
  if (expected === undefined) throw new Error("The source has no neutral status identifiers");
  expect(neutral(current(design))?.replaceAll("`", "")).toBe(expected.replaceAll("`", ""));
});
