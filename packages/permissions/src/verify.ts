import { PORTAL_ONLY, type PortalOnlyRow } from "./portal-only";

export function portalOnlyProblems(rows: readonly PortalOnlyRow[]): string[] {
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    const problems = [
      ...(row.reason.trim() === "" ? [`${row.procedure}: the row gives no reason`] : []),
      ...(seen.has(row.procedure) ? [`${row.procedure}: the row is listed twice`] : []),
    ];
    seen.add(row.procedure);
    return problems;
  });
}

if (import.meta.main) {
  const problems = portalOnlyProblems(PORTAL_ONLY);
  for (const problem of problems) console.error(`permissions:verify: ${problem}`);
  console.log(`permissions:verify: ${PORTAL_ONLY.length} rows, ${problems.length} problems`);
  process.exit(problems.length === 0 ? 0 : 1);
}
