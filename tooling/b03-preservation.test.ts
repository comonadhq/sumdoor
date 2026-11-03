import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBriefSessions, parseDependsOn, parseLedger } from "./forecast/graph";
import { REPO_ROOT } from "./never-name";

const BASE = "249c82d17a3dd2cbf4870a4db6d295cee3bdd145";
const OLD = "a7b38ba5f4bc50f46f3f3bf937b556a8c5accd07";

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
  expect(row(current(log), "DZ-91")).toBe(row(at(OLD, log), "DZ-91"));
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
  expect(dependencies(current(programme))).toEqual(dependencies(at(BASE, programme)));
  const design = "docs/product/design-system.md";
  const neutral = (text: string) =>
    text.split("\n").find((line) => line.startsWith("| `neutral` |") && line.includes("excluded"));
  const expected = neutral(at(BASE, design));
  if (expected === undefined) throw new Error("The source has no neutral status identifiers");
  expect(neutral(current(design))?.replaceAll("`", "")).toBe(expected.replaceAll("`", ""));
});
