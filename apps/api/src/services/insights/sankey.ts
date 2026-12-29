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
    if (coverage.status === "complete") coverage.status = "partial";
  }
  return SANKEY.report.parse(projection);
}
