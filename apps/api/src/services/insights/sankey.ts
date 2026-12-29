import { projectSankeyReport, type SankeyQuery, type SankeyReport } from "@sumdoor/ledger/sankey";

import { SANKEY, statementEvidence } from "./basis";

export { SANKEY };

type Gap = SankeyReport["coverage"]["reasons"][number];

export function buildSankey(query: SankeyQuery, omissions?: { reason: Gap; held: number }) {
  const projection = projectSankeyReport({
    ...query,
    statements: statementEvidence(query),
    topMerchantsPerCategory: query.topMerchantsPerCategory ?? 3,
  });
  const { coverage } = projection;
  if (omissions) {
    coverage.omittedRows += omissions.held;
    if (!coverage.reasons.includes(omissions.reason)) coverage.reasons.push(omissions.reason);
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
