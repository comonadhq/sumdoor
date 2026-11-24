import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { parseSync } from "oxc-parser";

export function checkLogos(path: string, source: string): string[] {
  const parsed = parseSync(path, source);
  if (parsed.errors.length > 0) return ["cannot parse logo source"];
  const imports = parsed.program.body.filter((node) => node.type === "ImportDeclaration");
  const problems: string[] = [];
  if (imports.some((node) => node.source.value === "next/image"))
    problems.push("next/image is forbidden in financial UI");
  const auth = /\/(?:\(public\)|login|verify|auth)(?:\/|$)/.test(path);
  if (
    auth &&
    (imports.some((node) => /(?:logo-img|\/brand)(?:$|\/)/.test(node.source.value)) ||
      /<(?:LogoImg|img)\b/.test(source))
  ) {
    problems.push("logos are forbidden on authentication routes");
  }
  return problems;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..");
  const files = ["packages/ui/src", "apps/dashboard/src"].flatMap((dir) =>
    [...new Glob("**/*.{ts,tsx}").scanSync({ cwd: join(root, dir) })]
      .filter((path) => !path.includes(".test."))
      .map((path) => join(dir, path)),
  );
  const problems = files.flatMap((path) =>
    checkLogos(path, readFileSync(join(root, path), "utf8")).map(
      (problem) => `${path}: ${problem}`,
    ),
  );
  for (const problem of problems) console.error(problem);
  console.log(`logo-img: ${files.length} files, ${problems.length} failures`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
