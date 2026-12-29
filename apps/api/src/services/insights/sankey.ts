import { projectSankeyReport, type SankeyQuery } from "@sumdoor/ledger/sankey";

import { SANKEY, statementEvidence } from "./basis";

export { SANKEY };

export function buildSankey(
  query: SankeyQuery,
  omissions?: { held: number; estimateGaps: readonly ("no_original_amount" | "missing_rate")[] },
  contributions?: Parameters<typeof projectSankeyReport>[1],
) {
  const projection = projectSankeyReport(
    {
      ...query,
      statements: statementEvidence(query),
      topMerchantsPerCategory: query.topMerchantsPerCategory ?? 3,
    },
    contributions,
  );
  const { coverage } = projection;
  if (omissions && (omissions.held || omissions.estimateGaps.length)) {
    coverage.omittedRows += omissions.held;
    const reasons = new Set([...coverage.reasons, ...omissions.estimateGaps]);
    if (omissions.held) reasons.add("needs_review");
    coverage.reasons = [...reasons].sort();
    if (!coverage.countedRows && (coverage.omittedRows || reasons.has("missing_rate"))) {
      coverage.status = "not_available";
      projection.nodes = [];
      projection.links = [];
      projection.summary = null;
      projection.impliedFxCostMinor = null;
    } else {
      coverage.status = "partial";
    }
  }
  return SANKEY.report.parse(projection);
}
