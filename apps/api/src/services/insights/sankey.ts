import { projectSankeyReport, type SankeyQuery } from "@sumdoor/ledger/sankey";

import { SANKEY, statementEvidence } from "./basis";

export { SANKEY };

export function buildSankey(
  query: SankeyQuery,
  omissions?: { held: number; noOriginalAmount: boolean },
) {
  const projection = projectSankeyReport({
    ...query,
    statements: statementEvidence(query),
    topMerchantsPerCategory: query.topMerchantsPerCategory ?? 3,
  });
  const { coverage } = projection;
  if (omissions && (omissions.held || omissions.noOriginalAmount)) {
    coverage.omittedRows += omissions.held;
    if (omissions.held) coverage.reasons.push("needs_review");
    if (omissions.noOriginalAmount) coverage.reasons.push("no_original_amount");
    coverage.reasons.sort();
    if (coverage.omittedRows > 0 && coverage.countedRows === 0) {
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
