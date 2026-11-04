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
          (/(?:^|[\s|])(?:[~^<>=]*\s*)?3(?:\.|$|[x*\s])/.test(version) || version === "*")
        )
          diagnostics.push(`${path}: Tailwind major 3 is refused`);
      }
  }
  return { diagnostics, pending: [] };
}
