import { z } from "zod";
import { DEP_FIELDS } from "./never-build";
import type { GateReport, Sources } from "./source";

const dependencies = z.record(z.string(), z.string());
const manifest = z
  .object({
    dependencies: dependencies.optional(),
    devDependencies: dependencies.optional(),
    peerDependencies: dependencies.optional(),
    optionalDependencies: dependencies.optional(),
    catalog: dependencies.optional(),
    catalogs: z.record(z.string(), dependencies).optional(),
    workspaces: z
      .union([
        z.array(z.string()),
        z
          .object({
            catalog: dependencies.optional(),
            catalogs: z.record(z.string(), dependencies).optional(),
          })
          .passthrough(),
      ])
      .optional(),
  })
  .passthrough();

const VERSION = String.raw`v?(0|[1-9]\d*)(?:\.(?:0|[1-9]\d*|[xX*])){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?`;
function excludesTailwindThree(range: string): boolean {
  const plain = new RegExp(`^[~^=]?\\s*${VERSION}$`);
  const hyphen = new RegExp(`^${VERSION}\\s+-\\s+${VERSION}$`);
  const atom = new RegExp(`[<>]=?\\s*${VERSION}`, "g");
  const bound = new RegExp(`^(>=|<=|>|<)\\s*${VERSION}$`);
  return range.split("||").every((raw) => {
    const clause = raw.trim();
    const simple = plain.exec(clause);
    if (simple) return simple[1] !== "3";
    const span = hyphen.exec(clause);
    if (span) {
      const lower = Number(span[1]);
      const upper = Number(span[2]);
      return (
        (Number.isSafeInteger(lower) && lower >= 4) || (Number.isSafeInteger(upper) && upper <= 2)
      );
    }
    const tokens = clause.match(atom) ?? [];
    if (tokens.length === 0 || tokens.join("").replace(/\s+/g, "") !== clause.replace(/\s+/g, ""))
      return false;
    return tokens.some((token) => {
      const parsed = bound.exec(token);
      if (!parsed) return false;
      const major = Number(parsed[2]);
      if (!Number.isSafeInteger(major)) return false;
      if ((parsed[1] === ">" || parsed[1] === ">=") && major >= 4) return true;
      if ((parsed[1] === "<" || parsed[1] === "<=") && major <= 2) return true;
      if (!clause.includes("-") && /^<\s*v?3(?:\.0){0,2}$/.test(token)) return true;
      return /^>\s*v?3$/.test(token);
    });
  });
}

export function checkDependencies(files: Sources): GateReport {
  const diagnostics: string[] = [];
  const root = manifest.parse(JSON.parse(files.get("package.json") ?? "{}"));
  const workspace = Array.isArray(root.workspaces) ? undefined : root.workspaces;
  const refused = [
    ...(files.get("tooling/never-build.txt") ?? "").matchAll(/^dep\s+(\S+)/gm),
  ].flatMap((match) => match[1] ?? []);
  for (const [path, text] of files) {
    if (!/(^|\/)package\.json$/.test(path)) continue;
    const data = manifest.parse(JSON.parse(text));
    for (const field of DEP_FIELDS)
      for (const [declared, specifier] of Object.entries(data[field] ?? {})) {
        const catalogueName = specifier.startsWith("catalog:")
          ? specifier.slice("catalog:".length)
          : undefined;
        const catalogue =
          catalogueName === ""
            ? (workspace?.catalog ?? root.catalog)
            : catalogueName === undefined
              ? undefined
              : (workspace?.catalogs?.[catalogueName] ?? root.catalogs?.[catalogueName]);
        const resolved = catalogueName === undefined ? specifier : (catalogue?.[declared] ?? "");
        const aliased = /^npm:((?:@[^/]+\/)?[^@]+)(?:@(.+))?$/.exec(resolved);
        const name = aliased?.[1] ?? declared;
        const version = aliased?.[2] ?? resolved;
        if (catalogueName !== undefined && resolved === "")
          diagnostics.push(`${path}: missing catalogue value ${declared}`);
        const banned =
          ["@radix-ui/react-icons", "react-icons"].includes(name) ||
          refused.some((pattern) =>
            pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern,
          ) ||
          (path === "apps/dashboard/package.json" &&
            /^(pg|postgres|drizzle-orm|@nech\/db)$/.test(name));
        if (banned) diagnostics.push(`${path}: refused dependency ${name}`);
        if (
          name === "tailwindcss" &&
          !(catalogueName !== undefined && resolved === "") &&
          !excludesTailwindThree(version)
        ) {
          const explicitThree = /^[~^=]?\s*v?3(?:\.|$|[xX*\s])/.test(version) || version === "*";
          diagnostics.push(
            `${path}: ${explicitThree ? "Tailwind major 3 is refused" : "Tailwind range cannot exclude major 3"}`,
          );
        }
      }
  }
  return { diagnostics, pending: [] };
}
