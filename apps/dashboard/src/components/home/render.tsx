import type { HomePeriod } from "../../lib/home-layout";
import { HydrateClient, prefetch, trpc } from "../../trpc/server";
import type { ReportWidgetId } from "../widgets/registry";
import { ReportCard } from "./report-card";

export async function renderReport(
  id: ReportWidgetId,
  period: HomePeriod = "month",
  hidden = false,
) {
  if (hidden) return <ReportCard id={id} />;
  const input = { period };
  if (id === "money_flow") await prefetch(trpc.reports.sankey.queryOptions(input));
  else if (id === "spending_by_category")
    await prefetch(trpc.reports.spendingByCategory.queryOptions(input));
  else await prefetch(trpc.reports.cashFlow.queryOptions(input));
  return (
    <HydrateClient>
      <ReportCard id={id} />
    </HydrateClient>
  );
}
